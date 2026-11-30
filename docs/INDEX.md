# idh-cli 文档与实现索引

聚合工作区先读 [IDH总索引](../../docs/INDEX.md)。当前本仓main是HTTP MCP网关实现，不能用私有候选的application.py/device_mcp.py拆分来解释本仓。

| 要查什么 | 入口 |
|---|---|
| 安装/命令/连接模型 | [README](../README.md)；src/idh/cli.py、models.py、config.py |
| MCP代理/路由 | src/idh/gateway.py、http_mcp.py；tests/test_gateway.py |
| 电脑面板 | src/idh/cli.py、panel.html；tests/test_agent_cli.py |
| 配置与升级 | src/idh/settings.py、config.py、selfupdate.py |
| 组件打包 | scripts/build_component.py、pyproject.toml；tests/test_component_build.py |

运行单元测试须明确使用本仓src而不是site-packages同名旧包。聚合库提供正确profile下的精确定位和选测；独立检出时本页和README为入口。修改实现后更新对应入口、合同和验证说明，不把源码存在当真机通过。
