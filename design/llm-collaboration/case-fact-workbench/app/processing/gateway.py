"""Model gateway boundary and deterministic fixture implementation."""
import json
import os
import re
from typing import Any, Dict, List, Optional

try:
    from typing import Protocol
except ImportError:  # pragma: no cover - Python 3.7 compatibility fallback
    Protocol = object  # type: ignore


DATE_PATTERN = re.compile(
    r"(?:\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日|"
    r"\d{4}\s*年\s*\d{1,2}\s*月|"
    r"\d{1,2}\s*月\s*\d{1,2}\s*日)"
)
PLACEHOLDERS = ("", "—", "-", "待填", "待补")


class ModelGatewayError(RuntimeError):
    def __init__(self, code, message):
        super(ModelGatewayError, self).__init__("%s: %s" % (code, message))
        self.code = code
        self.message = message


class ModelGateway(Protocol):
    profile_version: str

    def generate(self, request):  # pragma: no cover - protocol only
        """Return a JSON string or dict matching the two-table draft schema."""
        ...


def _clean_line(line):
    value = line.strip()
    if value in PLACEHOLDERS:
        return None
    return value


def _pick_quote(text):
    """Pick a deterministic, verifiable excerpt from one page."""
    lines = []
    for raw_line in (text or "").splitlines():
        line = _clean_line(raw_line)
        if line is not None:
            lines.append(line)
    if not lines:
        return None
    for line in lines:
        if DATE_PATTERN.search(line):
            return line[:160]
    return lines[0][:160]


def _extract_time(quote):
    match = DATE_PATTERN.search(quote or "")
    if match:
        return re.sub(r"\s+", "", match.group(0))
    return "材料记载"


class FixtureModelGateway(object):
    """Deterministic synthetic model used for offline acceptance.

    The generated facts are intentionally written for fixtures (not copied
    from ``case-fact-reader/assets/example.json``).  Quotes are taken verbatim
    from the supplied material pages so that ``tables.py build --text`` can
    perform real quote-hit validation.
    """

    profile_version = "fixture-v1"
    # Fixture 调用是确定性、零成本且无外部副作用的纯函数，崩溃后可安全恢复重试。
    retry_safe = True

    def generate(self, request: Dict[str, Any]) -> Dict[str, Any]:
        case = request.get("case") or {}
        parties = []
        for party in case.get("parties") or []:
            value = str(party).strip()
            if value and value not in parties:
                parties.append(value)
        if len(parties) >= 2:
            first_party, second_party = parties[0], parties[1]
        elif len(parties) == 1:
            first_party = parties[0]
            second_party = parties[0] + "经办人"
        else:
            first_party, second_party = "材料甲方", "材料乙方"

        materials = request.get("materials") or []
        sources = {}
        source_pages = []
        for material in materials:
            material_name = str(
                material.get("name") or material.get("material_id") or "材料"
            )
            for page in material.get("pages") or []:
                quote = _pick_quote(page.get("text", ""))
                if not quote:
                    continue
                key = "S%d" % (len(sources) + 1)
                page_no = page.get("page_no")
                locator = "%s 第%s页" % (material_name, page_no)
                sources[key] = {"locator": locator, "quote": quote}
                source_pages.append((key, quote))

        if not sources or not source_pages:
            return {}

        people = {
            "P1": {
                "name": first_party,
                "role": "材料记载的一方当事人",
                "refs": list(sources.keys()),
            },
            "P2": {
                "name": second_party,
                "role": "材料记载的另一方当事人",
                "refs": list(sources.keys()),
            },
        }
        events = []
        for index, (key, quote) in enumerate(source_pages, 1):
            events.append(
                {
                    "time": _extract_time(quote),
                    "title": "%s与%s材料记录%d" % (first_party, second_party, index),
                    "detail": "合成测试事实：%s与%s就材料所载事项形成一次记录。"
                    % (first_party, second_party),
                    "refs": [key],
                    "actions": {
                        "P1": "作为材料记载的一方参与事项",
                        "P2": "作为材料记载的另一方参与事项",
                    },
                }
            )
        return {"sources": sources, "people": people, "events": events}


class HttpModelGateway(object):
    """Configuration skeleton for an external HTTP model gateway.

    Tests never instantiate calls through this class.  Credentials are read
    only from an environment variable named by the caller; no credential files
    are opened here.
    """

    profile_version = "http-v1"
    # 默认 fail-closed：无法确认外部提供方是否按幂等键去重时，不自动重发未知结果。
    retry_safe = False

    def __init__(
        self,
        base_url: Optional[str] = None,
        model: Optional[str] = None,
        api_key_env: Optional[str] = None,
        timeout: float = 60.0,
        retry_safe: bool = False,
    ):
        self.base_url = base_url
        self.model = model
        self.api_key_env = api_key_env
        self.timeout = timeout
        self.retry_safe = bool(retry_safe)

    def _resolve_api_key(self):
        if self.api_key_env:
            return os.environ.get(self.api_key_env)
        api_key = os.environ.get("WORKBENCH_MODEL_API_KEY")
        if api_key:
            return api_key
        return os.environ.get("CASE_FACT_MODEL_API_KEY")

    def generate(self, request):
        if not self.base_url or not self.model:
            raise ModelGatewayError(
                "MODEL_CONFIG_ERROR", "未配置外部模型网关地址或模型名称"
            )
        try:
            import httpx
        except ImportError as error:  # pragma: no cover - dependency declared
            raise ModelGatewayError("MODEL_DEPENDENCY_ERROR", str(error))
        headers = {"Content-Type": "application/json"}
        api_key = self._resolve_api_key()
        if api_key:
            headers["Authorization"] = "Bearer " + api_key
        payload = {
            "model": self.model,
            "messages": [
                {
                    "role": "system",
                    "content": "按 case-fact-reader 输出契约返回 sources、people、events JSON，只返回 JSON。",
                },
                {
                    "role": "user",
                    "content": json.dumps(request, ensure_ascii=False),
                },
            ],
            "response_format": {"type": "json_object"},
        }
        url = self.base_url.rstrip("/")
        if not url.endswith("/chat/completions"):
            url = url + "/chat/completions"
        try:
            response = httpx.post(
                url, headers=headers, json=payload, timeout=self.timeout
            )
            response.raise_for_status()
            body = response.json()
            return body["choices"][0]["message"]["content"]
        except Exception as error:
            raise ModelGatewayError("MODEL_HTTP_ERROR", str(error))


def build_gateway(settings=None):
    """按统一 Settings 构造默认网关；显式非 fixture 配置失败即拒绝。"""
    if settings is None:
        from app.settings import get_settings  # type: ignore

        settings = get_settings()
    selected = (settings.model_gateway or "fixture").strip().lower() or "fixture"
    if selected == "fixture":
        return FixtureModelGateway()
    if selected == "http":
        if not settings.model_base_url or not settings.model_name:
            raise ModelGatewayError(
                "MODEL_CONFIG_ERROR",
                "WORKBENCH_MODEL_GATEWAY=http 时必须配置 WORKBENCH_MODEL_BASE_URL 与 WORKBENCH_MODEL_NAME",
            )
        return HttpModelGateway(
            base_url=settings.model_base_url,
            model=settings.model_name,
        )
    raise ModelGatewayError(
        "MODEL_GATEWAY_UNSUPPORTED",
        "不支持的模型网关配置: %s" % settings.model_gateway,
    )
