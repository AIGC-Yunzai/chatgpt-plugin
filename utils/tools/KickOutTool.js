import { AbstractTool } from './AbstractTool.js'

export class KickOutTool extends AbstractTool {

  name = 'kickOut'

  parameters = {
    properties: {
      qq: {
        type: 'string',
        description: '你想踢出的那个人的qq号，默认为聊天对象'
      },
      groupId: {
        type: 'string',
        description: '群号'
      },
      isPunish: {
        type: 'string',
        description: '是否是惩罚性质的踢出（仅 Bot 主人或本群管理员/群主发起时生效，设置为 true 表示因违规行为惩罚踢出）'
      }
    },
    required: ['groupId']
  }

  func = async function (opts, e) {
    let { qq, groupId, isPunish } = opts
    qq = isNaN(qq) || !qq ? e?.sender?.user_id : parseInt(String(qq).trim())
    groupId = isNaN(groupId) || !groupId ? e?.group_id : parseInt(String(groupId).trim())
    // 工具内自查仅读服务端事件 e（绝不信任 opts.isAdmin / opts.sender），且不提供普通群友自踢旁路（ADR-0018）。
    const isMaster = Boolean(e?.isMaster)
    const isGroupAdmin = ['admin', 'owner'].includes(e?.sender?.role)
    if (!isMaster && !(isGroupAdmin && e?.group_id != null && groupId != null && String(e.group_id) === String(groupId))) {
      return 'Error: 只有 Bot 主人或本群管理员/群主可以使用踢人工具。'
    }
    console.log('kickout', groupId, qq)
    let group = await e.bot.pickGroup(groupId)
    await group.kickMember(qq)
    if (isPunish === 'true') {
      return `the user ${qq} has been kicked out from group ${groupId} as punishment because of his 不正当行为`
    }
    return `the user ${qq} has been kicked out from group ${groupId}`
  }

  description = 'Useful when you want to kick someone out of the group. '
}
