# 手机／电脑单一合同

2026-11-27 用户明确：没有遗留用户或版本，**不做旧 IDH 兼容层**。越狱版 Agent、idhjd、Manager 与 PC 的新合同同批构建、部署和验收；不单独更新一侧。

完整合同由 IOSDecryptHub 的 `docs/UNIFIED_CLIENT_DEVICE_CONTRACT.md` 定义。工作区内真源位于 `IDH/IOSDecryptHub/` 对应文件；不要在客户端另建一套 schema／默认值或旧形态转换器。

本仓需遵守：

- 一个标准 MCP tools/call 结果，`isError` 为 JSON boolean，`structuredContent` 为实际数据对象。删除旧双层展开、数字 flag 适配及旧错误字符串猜测。
- 唯一 schemaVersion 2 App 设置模型，功能组与真正叶子统一归入共享 catalogue；Manager／PC／JSON／MCP 不分叉。旧 schema1 文档拒绝而非迁移。
- 目标、进程代际、revision 与确认绑定。配置可以导入新文档的选定板块，但不能丢字段、覆盖并发修改或偷偷重启。
- 完整原功能和真实记录保留；回滚备份不是运行时兼容层。TrollStore 独立产品边界不变。

当前只完成 MCP 单层结果基础的代码与主机测试；不能把本文件或编译通过当作新合同、全部功能或两端上线已经完成。
