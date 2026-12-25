# HANDOVER v0.162 — 阿里云试点（`10443` 纯 IP HTTPS）、`pro6000d` 哈希鉴权同步与单次填 Key 联动

- 日期：2026-12-25
- 基线：v0.161（`592066c`）
- 范围：阿里云单机试点 `lianyue-collab-pilot` 部署验证、同源 `SHA-256` 哈希鉴权同步、桌面端「模型与密钥」单次填入 `lawFirmApiKey` 自动绑定云端协作身份。
- **边界声明：本轮为单机试点（`COLLAB_DURABILITY_MODE=isolated`，无异机同步副本与自动备份），不得视为生产 Go/No-Go；本机工作台仍默认 `COLLAB_MODE=local`，未迁移真实办案日志。**

## 1. 背景与改动

1. **阿里云单机试点部署（`47.107.140.75:10443`）**
   - 因 IP 地址在 TLS 握手时不发 SNI，`443` 端口无法命中 IP 证书，故改用独立端口 `10443`（复用现有受信任 Let's Encrypt IP 证书，与 `9443` / `8743` 同模式）；原有 `443`、`9443` 与 `lyjvjun.com` 未改动且保持 HTTP 200。
   - 容器严格限额运行（`postgres:16-alpine` 限额 `256m` / 无宿主机暴露端口，实测 `16.3 MiB`；`lianyue-collab-api:v0.161-pilot` 限额 `224m` / 仅绑 `127.0.0.1:8790`，实测 `59.7 MiB`），合计仅约 `76 MiB`；全部 13 份 SQL 迁移自动完成。
   - 主机可用内存 `463 MiB`、磁盘可用 `14 GiB`（已用 `65%`）。
2. **`pro6000d` 同事 Key 列表纯哈希同步**
   - 确认 `9443` 网关通过 FRP 转发至 `pro6000d`，同事鉴权表位于 `pro6000d` 的 `/opt/vllm-gateway/keys.json`（共 99 条）。
   - **零明文原则**：在 `pro6000d` 本机计算 `SHA-256` 哈希，跳过 8 条测试/默认/短 Key 条目（保留 91 名真实同事：90 active、1 disabled），仅将哈希导入阿里云 `lianyue-pilot` 工作区的 `members` 与 `member_tokens` 表；`居君` 沿用既有 `admin` 成员 UUID（并存原试点 Key 与大模型 Key），`唐德杰` 保持 `disabled` 并吊销 Token。
   - 实测同一把 `pro6000d` Key 同时通过 `9443 /v1/models`（HTTP 200）与 `10443 /v1/workspaces/lianyue-pilot/whoami`（HTTP 200）；已停用账号返回 HTTP 401。
3. **桌面端「一次填 Key」联动**
   - `apps/web/src/components/SettingsModal.tsx`：保存 `lawFirmApiKey`（长度 ≥32）后，自动以同一 Key 调用 `PUT /api/team-collab/config` 探活并保存至本机私有 `0600` 文件（非阻塞，失败不影响大模型/OCR 配置保存）。
   - `apps/web/src/components/TeamCollabSettings.tsx`：默认服务器地址设为 `https://47.107.140.75:10443`，工作区 `lianyue-pilot`，补充同源鉴权说明。

## 2. 修改文件清单

- `apps/web/src/components/SettingsModal.tsx`
- `apps/web/src/components/TeamCollabSettings.tsx`

（零密钥、零 Token、零 SSH 私钥或路径入库。）

## 3. 已实测项

- 外网直连（无 `-k` 忽略证书）：
  - `https://47.107.140.75:10443/health` → HTTP 200
  - `https://47.107.140.75:10443/ready` → HTTP 200（`writes: true`）
  - `https://47.107.140.75:10443/v1/workspaces/lianyue-pilot/whoami` → HTTP 200（`pro6000d` 启用 Key） / HTTP 401（已停用 Key）
- 原有服务：`https://lyjvjun.com/` → HTTP 200；`https://47.107.140.75:9443/ocr/v1/health` → HTTP 200；`https://47.107.140.75:9443/v1/models` → HTTP 200。
- `pro6000d` → `lianyue-pilot` 同步结果：`91` 成员（`90 active`、`1 disabled`）、`91 active tokens`、`1 revoked token`。
- 本机 Web 构建（`index-DUWsEzyR.js`）与测试：**273 / 273 通过（0 失败）**；服务端/中央/MCP/Python 未改代码，沿用 v0.161 全量结果。

## 4. 未测项与后续建议

1. `pro6000d` 后续增删/停用同事 Key 时，需重新执行纯哈希幂等同步（或后续演进为在线校验 + 本地哈希缓存）。
2. 共用大模型 Key 与云端日志 Key 时，需提醒每位同事妥善保管个人 Key，泄露时须同时在 `pro6000d` 与阿里云吊销。
3. 试点仍为单机 `isolated` 模式，未配置异机同步副本与自动备份；正式切换 `COLLAB_MODE=remote` 前须补齐容灾与真实双机验收。
4. IP 证书当前有效至 2026-12-30，复用既有自动续期软链，随 Nginx reload 自动更新。
