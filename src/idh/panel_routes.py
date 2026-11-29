"""Current panel routes and unchanged request/response fences."""
import re

APP_EXPORT_ROUTE = re.compile(r"/api/apps/([A-Za-z0-9][A-Za-z0-9._-]{0,254})/export")
APP_EVENTS_ROUTE = re.compile(r"/api/apps/[A-Za-z0-9][A-Za-z0-9._-]{0,254}/events")
APP_ICON_ROUTE = re.compile(r"/api/apps/[A-Za-z0-9][A-Za-z0-9._-]{0,254}/icon")
APP_SETTINGS_ROUTE = re.compile(r"/api/apps/[A-Za-z0-9][A-Za-z0-9._-]{0,254}/settings")
APP_PROCESS_READ_ROUTE = re.compile(
    r"/api/apps/([A-Za-z0-9][A-Za-z0-9._-]{0,254})/tools/"
    r"(files(?:/(?:preview|download))?|symbols(?:/images)?|dump/(?:images|status|download|image))"
)
APP_ADVANCED_ROUTE = re.compile(
    r"/api/apps/([A-Za-z0-9][A-Za-z0-9._-]{0,254})/advanced/(process|diagnostics|settings|webkit-probe)"
)
APP_WEBKIT_ROUTE = re.compile(r"/api/apps/([A-Za-z0-9][A-Za-z0-9._-]{0,254})/advanced/webkit-probe")
APP_DUMP_ROUTE = re.compile(r"/api/apps/[A-Za-z0-9][A-Za-z0-9._-]{0,254}/tools/dump")
APP_ARTIFACT_ROUTE = re.compile(
    r"/api/apps/([A-Za-z0-9][A-Za-z0-9._-]{0,254})/artifacts(?:/([0-9a-f]{32})/download)?")
SETTINGS_ROUTE = "/api/session-settings"
SETTINGS_MAX_BYTES = 4096
# Complete document<=24KiB, plus device/revision/process-generation envelope.
APP_SETTINGS_MAX_BYTES = 32 * 1024
# 设备侧注入接口（GET 读 / POST 写）与本机设备注册表
DEVICE_READ = {"/api/apps", "/api/injection-scope", "/api/device-profile"}
DEVICE_WRITE = {"/api/injection-scope", "/api/apps/relaunch", "/api/apps/stop", "/api/apps/clear"}
DEVICES_ROUTE = "/api/devices"
BUNDLE_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,254}")
# 设备应答上限。文件预览的 hexdump 也走这条 JSON 通道（64KB 文件的 dump 约 260KB），
# 原来按 65537 字节读会被截断，json.loads 直接失败，表现为预览 502 空响应。
JSON_MAX_BYTES = 16 * 1024 * 1024
JSON_TIMEOUT_SECONDS = 10.0


