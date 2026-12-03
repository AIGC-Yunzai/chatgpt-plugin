/**
 * 沙箱工具执行入口的主人自查守卫（工具内自查）。
 * 在开启「群组消息合并」（groupMerge: true）的群聊中，注册层为稳定 tools 前缀缓存
 * 跳过主人独占沙箱的提问者闸过滤，由本守卫在 func 最前端直接拦截非主人调用（ADR-0018）。
 *
 * @param {boolean} masterOnly 对应沙箱的 *MasterOnly 配置开关
 * @param {object} e 服务端事件
 * @param {string} [toolLabel] 工具中文名
 * @returns {string | null} 被拒时返回错误文案，放行返回 null
 */
export function checkSandboxMasterOnly(masterOnly, e, toolLabel = '沙箱') {
  if (masterOnly && !e?.isMaster) {
    return `Error: 仅 Bot 主人可以使用${toolLabel}工具。`
  }
  return null
}
