import { describe, expect, it } from 'vitest'
import { compile } from './index'

describe('detectUnusedUtilities', () => {
  it('should detect unused utilities', async () => {
    const css = `
      @tailwind utilities;
    `
    
    const { detectUnusedUtilities } = await compile(css)
    
    // 使用一些工具类
    const usedCandidates = ['text-red-500', 'bg-blue-500', 'p-4']
    
    const unusedUtilities = detectUnusedUtilities(usedCandidates)
    
    // 应该返回所有未使用的工具类
    expect(Array.isArray(unusedUtilities)).toBe(true)
    expect(unusedUtilities.length).toBeGreaterThan(0)
    
    // 已使用的工具类不应该出现在未使用列表中
    for (const used of usedCandidates) {
      expect(unusedUtilities).not.toContain(used)
    }
  })
  
  it('should detect unused utilities with variants', async () => {
    const css = `
      @tailwind utilities;
    `
    
    const { detectUnusedUtilities } = await compile(css)
    
    // 使用一些带变体的工具类
    const usedCandidates = ['hover:text-red-500', 'md:bg-blue-500', 'lg:p-4']
    
    const unusedUtilities = detectUnusedUtilities(usedCandidates)
    
    // 应该返回所有未使用的工具类
    expect(Array.isArray(unusedUtilities)).toBe(true)
    
    // 已使用的工具类不应该出现在未使用列表中
    for (const used of usedCandidates) {
      expect(unusedUtilities).not.toContain(used)
    }
  })
})