# v0.121 待办原件与微信沟通记录

## 背景与处理

- 主控页的未立项待办原先只跳转收件箱。微信下载产生的待办使用微信来源标识，收件箱没有对应条目。现在从待办打开原件窗口，PDF 和图片可内联预览或在新窗口打开，也可下载原件。
- 工作台收件材料继续用原收件箱归档流程。微信来源支持搜索确认目标案件，按文书类型和目标案件真实目录推荐归档位置。用户确认后复制原件并登记。庭期或保全待办转入成功后才结束原未立项提醒，转入失败保留提醒。相同材料重试时复用已登记原件。
- 微信法院文书在登记未立项待办前写入本机私有原件关联，微信整批暂存、关闭批次或最近下载列表换页后仍能定位。历史关联只用现存的明确引用或可唯一验证的来源标识。找不到原件时直接说明原因。
- 主控页「微信 Bot 记录」展示本机收到的请求、处理状态、Bot 回执及发送失败原因。可以搜索内容或会话 ID，加载更早记录。现有本地摘要和回执能迁入历史，旧版未保存的正文无法恢复。发送状态记录微信接口接受情况，手机到达情况以微信端为准。
- 截图待办的案号、引句、文件名和来源指纹均与旧回归夹具一致。该测试只隔离了微信目录，遗漏台账根，导致样例进入正式台账。已补齐隔离。在正式台账执行 `VACUUM INTO` 并校验备份后，将唯一命中的样例标为已取消，保留其历史记录。

## 文件与接口

- `apps/server/src/index.ts` 新增 `GET /api/standalone-todos/:id/document`、`GET /api/standalone-todos/:id/original`、`POST /api/standalone-todos/:id/archive` 和 `GET /api/intake/:intakeId/preview`。沿用本机同源限制。原件访问支持下载，只允许已绑定的收件原件和微信私有暂存文件。
- `wechatChannel/courtSources.ts`、`courtArchive.ts`、`documentIntake.ts`、`fileDelivery.ts` 和 `store.ts` 负责原件关联、归档、实物判重及待办转入。普通收件原件查询由 `intakeEngine.ts` 提供，待办读取由 `standaloneTodoService.ts` 提供。
- `wechatChannel/conversation.ts` 和 `service.ts` 记录和读取沟通历史。新增 `GET /api/wechat/conversations`，支持 `q` 搜索和 `before` 翻页。会话记录 SQLite 和文书关联留在 `WECHAT_CHANNEL_DATA_ROOT` 的本机私有目录。案卷数据库结构沿用原实现。
- Web 入口和窗口在 `TodayDashboard.tsx`、`StandaloneTodoDocumentModal.tsx`、`WechatConversationModal.tsx` 和 `GlobalIntakeModal.tsx`，接口类型位于 Web `api.ts` 和共享 `types.ts`。
- `wechatDocumentIntake.test.ts` 隔离测试台账。隔离浏览器验收脚本为 `apps/server/scripts/test-todo-document-wechat-ui.mjs`，构建后可直接运行。

## 验收与边界

- 四包构建、服务端 468 项和 Web 81 项测试通过。隔离 Chrome 走通原件预览和下载、选案推荐、阻止越界目录、入卷核对原件字节、转入庭期、微信消息处理中可查、回执失败与补发去重、搜索和翻页。
- 本机 3090 已用新构建重启，健康检查配置一致，首页 JS、CSS 与新构建逐字节一致。正式微信记录接口可读取历史，正式台账中对应样例已从待办消失。微信发送测试使用隔离的模拟传输。
- 历史记录显示工作台实际收到的消息和已保留的旧回执。微信没有交付给本机、或旧版未保存的内容无法补查。后续验收微信端到端投递时可以对应核对手机和本机时间。
