import {
  compile,
  env,
  Features,
  Instrumentation,
  normalizePath,
  optimize,
  toSourceMap,
} from '@tailwindcss/node'
import { clearRequireCache } from '@tailwindcss/node/require-cache'
import { Scanner } from '@tailwindcss/oxide'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Plugin, ResolvedConfig, ViteDevServer } from 'vite'

const DEBUG = env.DEBUG
const SPECIAL_QUERY_RE = /[?&](?:worker|sharedworker|raw|url)\b/
const COMMON_JS_PROXY_RE = /\?commonjs-proxy/
const INLINE_STYLE_ID_RE = /[?&]index\=\d+\.css$/

export type PluginOptions = {
  /**
   * Optimize and minify the output CSS.
   */
  optimize?: boolean | { minify?: boolean }
}

export default function tailwindcss(opts: PluginOptions = {}): Plugin[] {
  let servers: ViteDevServer[] = []
  let config: ResolvedConfig | null = null

  let isSSR = false
  let shouldOptimize = true
  let minify = true

  let roots: DefaultMap<string, Root> = new DefaultMap((id) => {
    let cssResolver = config!.createResolver({
      ...config!.resolve,
      extensions: ['.css'],
      mainFields: ['style'],
      conditions: ['style', 'development|production'],
      tryIndex: false,
      preferRelative: true,
    })
    function customCssResolver(id: string, base: string) {
      return cssResolver(id, base, true, isSSR)
    }

    let jsResolver = config!.createResolver(config!.resolve)
    function customJsResolver(id: string, base: string) {
      return jsResolver(id, base, true, isSSR)
    }
    return new Root(
      id,
      config!.root,
      // Currently, Vite only supports CSS source maps in development and they
      // are off by default. Check to see if we need them or not.
      config?.css.devSourcemap ?? false,
      customCssResolver,
      customJsResolver,
    )
  })

  return [
    {
      // Step 1: Scan source files for candidates
      name: '@tailwindcss/vite:scan',
      enforce: 'pre',

      configureServer(server) {
        servers.push(server)
        
        // Add API endpoint for theme configuration updates
        server.middlewares.use('/__tailwind_theme_config/api', async (req, res) => {
          if (req.method === 'POST') {
            try {
              // Read the request body
              let body = '';
              for await (const chunk of req) {
                body += chunk;
              }
              const updates = JSON.parse(body);
              
              // Read existing tailwind.config.js file
              const configPath = path.join(process.cwd(), 'tailwind.config.js');
              let configContent = await fs.readFile(configPath, 'utf8');
              
              // Update the configuration
              let updatedConfig = configContent;
              
              // Handle theme.extend.colors
              if (updates.theme?.extend?.colors) {
                for (const [colorName, colorValue] of Object.entries(updates.theme.extend.colors)) {
                  const colorRegex = new RegExp(`colors:\s*\{([^}]*?)\}`, 'gms');
                  updatedConfig = updatedConfig.replace(colorRegex, (match, colorsContent) => {
                    // Check if color already exists
                    const colorLineRegex = new RegExp(`\s*${colorName}:\s*['"].*?['"],?`, 'gm');
                    if (colorLineRegex.test(colorsContent)) {
                      return match.replace(colorLineRegex, `  ${colorName}: '${colorValue}',`);
                    } else {
                      // Add new color
                      return `colors: {
${colorsContent.trim()}
  ${colorName}: '${colorValue}',
}`;
                    }
                  });
                }
              }
              
              // Handle theme.extend.spacing
              if (updates.theme?.extend?.spacing) {
                for (const [spacingName, spacingValue] of Object.entries(updates.theme.extend.spacing)) {
                  const spacingRegex = new RegExp(`spacing:\s*\{([^}]*?)\}`, 'gms');
                  updatedConfig = updatedConfig.replace(spacingRegex, (match, spacingContent) => {
                    // Check if spacing already exists
                    const spacingLineRegex = new RegExp(`\s*${spacingName}:\s*['"].*?['"],?`, 'gm');
                    if (spacingLineRegex.test(spacingContent)) {
                      return match.replace(spacingLineRegex, `  ${spacingName}: '${spacingValue}',`);
                    } else {
                      // Add new spacing
                      return `spacing: {
${spacingContent.trim()}
  ${spacingName}: '${spacingValue}',
}`;
                    }
                  });
                }
              }
              
              // Handle theme.extend.fontFamily
              if (updates.theme?.extend?.fontFamily) {
                for (const [fontName, fontValue] of Object.entries(updates.theme.extend.fontFamily)) {
                  const fontFamilyRegex = new RegExp(`fontFamily:\s*\{([^}]*?)\}`, 'gms');
                  updatedConfig = updatedConfig.replace(fontFamilyRegex, (match, fontFamilyContent) => {
                    // Check if font already exists
                    const fontLineRegex = new RegExp(`\s*${fontName}:\s*\[[^\]]*\],?`, 'gm');
                    if (fontLineRegex.test(fontFamilyContent)) {
                      return match.replace(fontLineRegex, `  ${fontName}: ['${fontValue.join("', '")}'],`);
                    } else {
                      // Add new font
                      return `fontFamily: {
${fontFamilyContent.trim()}
  ${fontName}: ['${fontValue.join("', '")}'],
}`;
                    }
                  });
                }
              }
              
              // Write back the updated configuration
              await fs.writeFile(configPath, updatedConfig, 'utf8');
              
              // Send response
              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: true, message: '配置已更新' }));
              
            } catch (error) {
              res.statusCode = 500;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: error.message }));
            }
          } else {
            res.statusCode = 405;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'Method not allowed' }));
          }
        });
        
        // Add custom route for theme configuration panel
        server.middlewares.use('/__tailwind_theme_config', async (req, res) => {
          res.setHeader('Content-Type', 'text/html')
          res.end(`
            <!DOCTYPE html>
            <html lang="zh-CN">
            <head>
              <meta charset="UTF-8">
              <meta name="viewport" content="width=device-width, initial-scale=1.0">
              <title>Tailwind CSS 主题配置</title>
              <script src="https://cdn.tailwindcss.com"></script>
              <style>
                .color-swatch { cursor: pointer; transition: transform 0.2s; }
                .color-swatch:hover { transform: scale(1.1); }
                .config-section { margin-bottom: 2rem; }
              </style>
            </head>
            <body class="bg-gray-100 min-h-screen">
              <div class="max-w-7xl mx-auto py-8 px-4">
                <h1 class="text-3xl font-bold mb-8 text-gray-800">Tailwind CSS 主题配置</h1>
                
                <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
                  <!-- 配置面板 -->
                  <div class="lg:col-span-2 space-y-6">
                    <!-- 颜色配置 -->
                    <div class="bg-white rounded-lg shadow-md p-6 config-section">
                      <h2 class="text-xl font-semibold mb-4 text-gray-800">颜色配置</h2>
                      <div class="grid grid-cols-6 gap-3">
                        <div class="color-swatch p-4 bg-red-500 rounded" onclick="changeColor('primary', '#ef4444')" title="#ef4444"></div>
                        <div class="color-swatch p-4 bg-blue-500 rounded" onclick="changeColor('primary', '#3b82f6')" title="#3b82f6"></div>
                        <div class="color-swatch p-4 bg-green-500 rounded" onclick="changeColor('primary', '#10b981')" title="#10b981"></div>
                        <div class="color-swatch p-4 bg-yellow-500 rounded" onclick="changeColor('primary', '#eab308')" title="#eab308"></div>
                        <div class="color-swatch p-4 bg-purple-500 rounded" onclick="changeColor('primary', '#8b5cf6')" title="#8b5cf6"></div>
                        <div class="color-swatch p-4 bg-pink-500 rounded" onclick="changeColor('primary', '#ec4899')" title="#ec4899"></div>
                      </div>
                    </div>
                    
                    <!-- 间距配置 -->
                    <div class="bg-white rounded-lg shadow-md p-6 config-section">
                      <h2 class="text-xl font-semibold mb-4 text-gray-800">间距配置</h2>
                      <div class="grid grid-cols-5 gap-3">
                        <button class="px-4 py-2 bg-gray-200 rounded hover:bg-gray-300" onclick="changeSpacing('sm', '0.5rem')">sm (0.5rem)</button>
                        <button class="px-4 py-2 bg-gray-200 rounded hover:bg-gray-300" onclick="changeSpacing('md', '1rem')">md (1rem)</button>
                        <button class="px-4 py-2 bg-gray-200 rounded hover:bg-gray-300" onclick="changeSpacing('lg', '1.5rem')">lg (1.5rem)</button>
                        <button class="px-4 py-2 bg-gray-200 rounded hover:bg-gray-300" onclick="changeSpacing('xl', '2rem')">xl (2rem)</button>
                        <button class="px-4 py-2 bg-gray-200 rounded hover:bg-gray-300" onclick="changeSpacing('2xl', '3rem')">2xl (3rem)</button>
                      </div>
                    </div>
                    
                    <!-- 字体配置 -->
                    <div class="bg-white rounded-lg shadow-md p-6 config-section">
                      <h2 class="text-xl font-semibold mb-4 text-gray-800">字体配置</h2>
                      <div class="grid grid-cols-3 gap-3">
                        <button class="px-4 py-2 bg-gray-200 rounded hover:bg-gray-300" onclick="changeFont('sans', 'Arial, sans-serif')">Arial</button>
                        <button class="px-4 py-2 bg-gray-200 rounded hover:bg-gray-300" onclick="changeFont('sans', 'Helvetica, sans-serif')">Helvetica</button>
                        <button class="px-4 py-2 bg-gray-200 rounded hover:bg-gray-300" onclick="changeFont('sans', 'Roboto, sans-serif')">Roboto</button>
                      </div>
                    </div>
                    
                    <!-- 主题模板 -->
                    <div class="bg-white rounded-lg shadow-md p-6 config-section">
                      <h2 class="text-xl font-semibold mb-4 text-gray-800">主题模板</h2>
                      <div class="grid grid-cols-2 gap-3">
                        <button class="px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600" onclick="loadTemplate('default')">默认模板</button>
                        <button class="px-4 py-2 bg-purple-500 text-white rounded hover:bg-purple-600" onclick="loadTemplate('dark')">深色模板</button>
                        <button class="px-4 py-2 bg-green-500 text-white rounded hover:bg-green-600" onclick="loadTemplate('green')">绿色模板</button>
                        <button class="px-4 py-2 bg-red-500 text-white rounded hover:bg-red-600" onclick="loadTemplate('red')">红色模板</button>
                      </div>
                    </div>
                  </div>
                  
                  <!-- 实时预览 -->
                  <div class="lg:col-span-1">
                    <div class="bg-white rounded-lg shadow-md p-6 sticky top-8">
                      <h2 class="text-xl font-semibold mb-4 text-gray-800">实时预览</h2>
                      <div class="space-y-4">
                        <div class="p-4 bg-primary rounded text-white">
                          <h3 class="text-lg font-semibold">主要颜色</h3>
                          <p>这是使用 primary 颜色的预览</p>
                        </div>
                        
                        <div class="space-y-2">
                          <div class="flex items-center space-x-4">
                            <div class="w-1/2 h-8 bg-gray-200 rounded"></div>
                            <div class="w-1/2 h-8 bg-gray-300 rounded"></div>
                          </div>
                          <p class="text-sm text-gray-600">间距预览</p>
                        </div>
                        
                        <div class="font-sans">
                          <p class="text-lg">这是 sans 字体的预览</p>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
              
              <script>
                async function updateConfig(updates) {
                  try {
                    const response = await fetch('/__tailwind_theme_config/api', {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                      },
                      body: JSON.stringify(updates),
                    });
                    
                    if (response.ok) {
                      // 重新加载页面以更新预览
                      document.documentElement.style.setProperty('--color-primary', updates.theme.extend.colors.primary);
                      console.log('配置已更新');
                    }
                  } catch (error) {
                    console.error('更新配置失败:', error);
                  }
                }
                
                function changeColor(name, value) {
                  updateConfig({
                    theme: {
                      extend: {
                        colors: {
                          [name]: value
                        }
                      }
                    }
                  });
                }
                
                function changeSpacing(name, value) {
                  updateConfig({
                    theme: {
                      extend: {
                        spacing: {
                          [name]: value
                        }
                      }
                    }
                  });
                }
                
                function changeFont(name, value) {
                  updateConfig({
                    theme: {
                      extend: {
                        fontFamily: {
                          [name]: [value]
                        }
                      }
                    }
                  });
                }
                
                function loadTemplate(template) {
                  const templates = {
                    default: {
                      theme: {
                        extend: {
                          colors: {
                            primary: '#3b82f6'
                          }
                        }
                      }
                    },
                    dark: {
                      theme: {
                        extend: {
                          colors: {
                            primary: '#8b5cf6',
                            background: '#1f2937'
                          }
                        }
                      }
                    },
                    green: {
                      theme: {
                        extend: {
                          colors: {
                            primary: '#10b981'
                          }
                        }
                      }
                    },
                    red: {
                      theme: {
                        extend: {
                          colors: {
                            primary: '#ef4444'
                          }
                        }
                      }
                    }
                  };
                  
                  updateConfig(templates[template]);
                }
              </script>
            </body>
            </html>
          `)
        })
      },

      async configResolved(_config) {
        config = _config
        isSSR = config.build.ssr !== false && config.build.ssr !== undefined

        // By default we optimize CSS during the build phase but if the user
        // provides explicit options we'll use those instead
        if (opts.optimize !== undefined) {
          shouldOptimize = opts.optimize !== false
        }

        // Minification is also performed when optimizing as long as it's also
        // enabled in Vite
        minify = shouldOptimize && config.build.cssMinify !== false

        // But again, the user can override that choice explicitly
        if (typeof opts.optimize === 'object') {
          minify = opts.optimize.minify !== false
        }
      },
    },

    {
      // Step 2 (serve mode): Generate CSS
      name: '@tailwindcss/vite:generate:serve',
      apply: 'serve',
      enforce: 'pre',

      async transform(src, id, options) {
        if (!isPotentialCssRootFile(id)) return

        using I = new Instrumentation()
        DEBUG && I.start('[@tailwindcss/vite] Generate CSS (serve)')

        let root = roots.get(id)

        let result = await root.generate(src, (file) => this.addWatchFile(file), I)
        if (!result) {
          roots.delete(id)
          return src
        }

        DEBUG && I.end('[@tailwindcss/vite] Generate CSS (serve)')
        return result
      },
    },

    {
      // Step 2 (full build): Generate CSS
      name: '@tailwindcss/vite:generate:build',
      apply: 'build',
      enforce: 'pre',

      async transform(src, id) {
        if (!isPotentialCssRootFile(id)) return

        using I = new Instrumentation()
        DEBUG && I.start('[@tailwindcss/vite] Generate CSS (build)')

        let root = roots.get(id)

        let result = await root.generate(src, (file) => this.addWatchFile(file), I)
        if (!result) {
          roots.delete(id)
          return src
        }
        DEBUG && I.end('[@tailwindcss/vite] Generate CSS (build)')

        if (shouldOptimize) {
          DEBUG && I.start('[@tailwindcss/vite] Optimize CSS')
          result = optimize(result.code, {
            minify,
            map: result.map,
          })
          DEBUG && I.end('[@tailwindcss/vite] Optimize CSS')
        }

        return result
      },
    },
  ] satisfies Plugin[]
}

function getExtension(id: string) {
  let [filename] = id.split('?', 2)
  return path.extname(filename).slice(1)
}

function isPotentialCssRootFile(id: string) {
  if (id.includes('/.vite/')) return
  let extension = getExtension(id)
  let isCssFile =
    (extension === 'css' || id.includes('&lang.css') || id.match(INLINE_STYLE_ID_RE)) &&
    // Don't intercept special static asset resources
    !SPECIAL_QUERY_RE.test(id) &&
    !COMMON_JS_PROXY_RE.test(id)
  return isCssFile
}

function idToPath(id: string) {
  return path.resolve(id.replace(/\?.*$/, ''))
}

/**
 * A Map that can generate default values for keys that don't exist.
 * Generated default values are added to the map to avoid recomputation.
 */
class DefaultMap<K, V> extends Map<K, V> {
  constructor(private factory: (key: K, self: DefaultMap<K, V>) => V) {
    super()
  }

  get(key: K): V {
    let value = super.get(key)

    if (value === undefined) {
      value = this.factory(key, this)
      this.set(key, value)
    }

    return value
  }
}

class Root {
  // The lazily-initialized Tailwind compiler components. These are persisted
  // throughout rebuilds but will be re-initialized if the rebuild strategy is
  // set to `full`.
  private compiler?: Awaited<ReturnType<typeof compile>>

  // The lazily-initialized Tailwind scanner.
  private scanner?: Scanner

  // List of all candidates that were being returned by the root scanner during
  // the lifetime of the root.
  private candidates: Set<string> = new Set<string>()

  // List of all build dependencies (e.g. imported  stylesheets or plugins) and
  // their last modification timestamp. If no mtime can be found, we need to
  // assume the file has always changed.
  private buildDependencies = new Map<string, number | null>()

  constructor(
    private id: string,
    private base: string,

    private enableSourceMaps: boolean,
    private customCssResolver: (id: string, base: string) => Promise<string | false | undefined>,
    private customJsResolver: (id: string, base: string) => Promise<string | false | undefined>,
  ) {}

  // Generate the CSS for the root file. This can return false if the file is
  // not considered a Tailwind root. When this happened, the root can be GCed.
  public async generate(
    content: string,
    _addWatchFile: (file: string) => void,
    I: Instrumentation,
  ): Promise<
    | {
        code: string
        map: string | undefined
      }
    | false
  > {
    let inputPath = idToPath(this.id)

    function addWatchFile(file: string) {
      // Don't watch the input file since it's already a dependency anc causes
      // issues with some setups (e.g. Qwik).
      if (file === inputPath) {
        return
      }

      // Scanning `.svg` file containing a `#` or `?` in the path will
      // crash Vite. We work around this for now by ignoring updates to them.
      //
      // https://github.com/tailwindlabs/tailwindcss/issues/16877
      if (/[\#\?].*\.svg$/.test(file)) {
        return
      }
      _addWatchFile(file)
    }

    let requiresBuildPromise = this.requiresBuild()
    let inputBase = path.dirname(path.resolve(inputPath))

    if (!this.compiler || !this.scanner || (await requiresBuildPromise)) {
      clearRequireCache(Array.from(this.buildDependencies.keys()))
      this.buildDependencies.clear()

      this.addBuildDependency(idToPath(inputPath))

      DEBUG && I.start('Setup compiler')
      let addBuildDependenciesPromises: Promise<void>[] = []
      this.compiler = await compile(content, {
        from: this.enableSourceMaps ? this.id : undefined,
        base: inputBase,
        shouldRewriteUrls: true,
        onDependency: (path) => {
          addWatchFile(path)
          addBuildDependenciesPromises.push(this.addBuildDependency(path))
        },

        customCssResolver: this.customCssResolver,
        customJsResolver: this.customJsResolver,
      })
      await Promise.all(addBuildDependenciesPromises)
      DEBUG && I.end('Setup compiler')

      DEBUG && I.start('Setup scanner')

      let sources = (() => {
        // Disable auto source detection
        if (this.compiler.root === 'none') {
          return []
        }

        // No root specified, auto-detect based on the `**/*` pattern
        if (this.compiler.root === null) {
          return [{ base: this.base, pattern: '**/*', negated: false }]
        }

        // Use the specified root
        return [{ ...this.compiler.root, negated: false }]
      })().concat(this.compiler.sources)

      this.scanner = new Scanner({ sources })
      DEBUG && I.end('Setup scanner')
    } else {
      for (let buildDependency of this.buildDependencies.keys()) {
        addWatchFile(buildDependency)
      }
    }

    if (
      !(
        this.compiler.features &
        (Features.AtApply | Features.JsPluginCompat | Features.ThemeFunction | Features.Utilities)
      )
    ) {
      return false
    }

    if (this.compiler.features & Features.Utilities) {
      // This should not be here, but right now the Vite plugin is setup where we
      // setup a new scanner and compiler every time we request the CSS file
      // (regardless whether it actually changed or not).
      DEBUG && I.start('Scan for candidates')
      for (let candidate of this.scanner.scan()) {
        this.candidates.add(candidate)
      }
      DEBUG && I.end('Scan for candidates')
    }

    if (this.compiler.features & Features.Utilities) {
      // Watch individual files found via custom `@source` paths
      for (let file of this.scanner.files) {
        addWatchFile(file)
      }

      // Watch globs found via custom `@source` paths
      for (let glob of this.scanner.globs) {
        if (glob.pattern[0] === '!') continue

        let relative = path.relative(this.base, glob.base)
        if (relative[0] !== '.') {
          relative = './' + relative
        }
        // Ensure relative is a posix style path since we will merge it with the
        // glob.
        relative = normalizePath(relative)

        addWatchFile(path.posix.join(relative, glob.pattern))

        let root = this.compiler.root

        if (root !== 'none' && root !== null) {
          let basePath = normalizePath(path.resolve(root.base, root.pattern))

          let isDir = await fs.stat(basePath).then(
            (stats) => stats.isDirectory(),
            () => false,
          )

          if (!isDir) {
            throw new Error(
              `The path given to \`source(…)\` must be a directory but got \`source(${basePath})\` instead.`,
            )
          }
        }
      }
    }

    DEBUG && I.start('Build CSS')
    let code = this.compiler.build([...this.candidates])
    DEBUG && I.end('Build CSS')

    DEBUG && I.start('Build Source Map')
    let map = this.enableSourceMaps ? toSourceMap(this.compiler.buildSourceMap()).raw : undefined
    DEBUG && I.end('Build Source Map')

    return {
      code,
      map,
    }
  }

  private async addBuildDependency(path: string) {
    let mtime: number | null = null
    try {
      mtime = (await fs.stat(path)).mtimeMs
    } catch {}
    this.buildDependencies.set(path, mtime)
  }

  private async requiresBuild(): Promise<boolean> {
    for (let [path, mtime] of this.buildDependencies) {
      if (mtime === null) return true
      try {
        let stat = await fs.stat(path)
        if (stat.mtimeMs > mtime) {
          return true
        }
      } catch {
        return true
      }
    }
    return false
  }
}
