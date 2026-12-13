"""Official-portal legal watchlist checker (`nobitax-jobs`).

Adapted from MIT `tndvnn/tncn` (`agent/quet_luat_moi.py` and
`references/quy-trinh-tu-cap-nhat-luat.md`).

Strict source-trust policy (ARCHITECTURE_PLAN §4.2, §4.4.4, §10.6):
- ONLY polls official Vietnamese government domains:
  `vbpl.vn`, `chinhphu.vn`, `mof.gov.vn`, `gdt.gov.vn` (and their official subdomains).
- Strictly rejects SEO legal blogs (`thuvienphapluat.vn`, `luatvietnam.vn`,
  `lawnet.vn`, etc.) and any spoofed/unlisted domain — including on HTTP redirects.
- Stages detected changes into a signed-manifest L1 review queue with
  `auto_promoted = False`. NEVER auto-promotes rule changes.
"""

from __future__ import annotations

import hashlib
import re
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable

from constants import (
    BLACKLISTED_SEO_LEGAL_DOMAINS,
    OFFICIAL_LEGAL_DOMAINS,
    REQUIRED_MANIFEST_FIELDS,
)


class DomainRejectedError(ValueError):
    """Raised when a URL targets a blacklisted SEO blog or non-official domain."""

    def __init__(self, url: str, host: str, code: str, message: str) -> None:
        super().__init__(message)
        self.url = url
        self.host = host
        self.code = code


@dataclass(frozen=True)
class WatchlistEntry:
    act_id: str
    doc_number: str
    title: str
    url: str
    tier: int = 1
    expected_status: str = "in_force"
    last_sha256: str | None = None


@dataclass(frozen=True)
class FetchedPortalDocument:
    url: str
    final_url: str
    status_code: int
    body: str
    detected_status: str | None = None


@dataclass(frozen=True)
class StagedChangeCandidate:
    candidate_id: str
    act_id: str
    doc_number: str
    source_url: str
    source_sha256: str
    change_reasons: tuple[str, ...]
    detected_status: str
    previous_status: str
    gate: str = "L1_human_review"
    auto_promoted: bool = False
    staged_at: str = ""
    manifest_template: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        data["change_reasons"] = list(self.change_reasons)
        return data


# Seed watchlist of core 2025-2026 Vietnam HKD & PIT primary acts (official portals only)
DEFAULT_WATCHLIST: tuple[WatchlistEntry, ...] = (
    WatchlistEntry(
        act_id="vn:law:109/2025/QH15",
        doc_number="109/2025/QH15",
        title="Luật Thuế thu nhập cá nhân (sửa đổi 2025)",
        url="https://vbpl.vn/TW/Pages/vbpq-toanvan.aspx?ItemID=1092025",
    ),
    WatchlistEntry(
        act_id="vn:law:108/2025/QH15",
        doc_number="108/2025/QH15",
        title="Luật Quản lý thuế (sửa đổi 2025)",
        url="https://vbpl.vn/TW/Pages/vbpq-toanvan.aspx?ItemID=1082025",
    ),
    WatchlistEntry(
        act_id="vn:decree:68/2026/ND-CP",
        doc_number="68/2026/NĐ-CP",
        title="Nghị định quy định về thuế đối với hộ kinh doanh, cá nhân kinh doanh",
        url="https://vanban.chinhphu.vn/?pageid=27160&docid=682026",
    ),
    WatchlistEntry(
        act_id="vn:decree:141/2026/ND-CP",
        doc_number="141/2026/NĐ-CP",
        title="Nghị định sửa đổi, bổ sung một số điều của Nghị định 68/2026/NĐ-CP",
        url="https://vanban.chinhphu.vn/?pageid=27160&docid=1412026",
    ),
    WatchlistEntry(
        act_id="vn:decree:252/2026/ND-CP",
        doc_number="252/2026/NĐ-CP",
        title="Nghị định hướng dẫn Luật Quản lý thuế & khấu trừ thuế sàn TMĐT",
        url="https://vanban.chinhphu.vn/?pageid=27160&docid=2522026",
    ),
    WatchlistEntry(
        act_id="vn:decree:253/2026/ND-CP",
        doc_number="253/2026/NĐ-CP",
        title="Nghị định hướng dẫn Luật Thuế thu nhập cá nhân",
        url="https://vanban.chinhphu.vn/?pageid=27160&docid=2532026",
    ),
    WatchlistEntry(
        act_id="vn:decree:254/2026/ND-CP",
        doc_number="254/2026/NĐ-CP",
        title="Nghị định quy định về hóa đơn, chứng từ điện tử",
        url="https://vanban.chinhphu.vn/?pageid=27160&docid=2542026",
    ),
    WatchlistEntry(
        act_id="vn:decree:398/2026/ND-CP",
        doc_number="398/2026/NĐ-CP",
        title="Nghị định giảm thuế TNCN cho cá nhân cư trú kinh doanh giai đoạn 2026–2027",
        url="https://vanban.chinhphu.vn/?pageid=27160&docid=3982026",
    ),
    WatchlistEntry(
        act_id="vn:circular:152/2025/TT-BTC",
        doc_number="152/2025/TT-BTC",
        title="Thông tư hướng dẫn chế độ kế toán hộ kinh doanh (S1a/S2a-HKD)",
        url="https://mof.gov.vn/webcenter/portal/btc/r/lvtc/vbpl/152-2025-tt-btc",
    ),
    WatchlistEntry(
        act_id="vn:circular:89/2026/TT-BTC",
        doc_number="89/2026/TT-BTC",
        title="Thông tư hướng dẫn hồ sơ khai thuế & biểu mẫu 01/CNKD, 02/QTT-TNCN",
        url="https://mof.gov.vn/webcenter/portal/btc/r/lvtc/vbpl/89-2026-tt-btc",
    ),
    WatchlistEntry(
        act_id="vn:guidance:gdt-notices",
        doc_number="GDT-PORTAL",
        title="Cổng thông tin Cục Thuế — Công văn hướng dẫn thuế HKD & TNCN",
        url="https://www.gdt.gov.vn/wps/portal",
        tier=2,
    ),
)

STATUS_SIGNAL_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("repealed", re.compile(r"(?i)\b(?:hết\s+hiệu\s+lực\s+toàn\s+bộ|bãi\s+bỏ\s+toàn\s+bộ|đã\s+hết\s+hiệu\s+lực)\b")),
    ("partially_amended", re.compile(r"(?i)\b(?:hết\s+hiệu\s+lực\s+một\s+phần|bị\s+sửa\s+đổi|sửa\s+đổi,\s*bổ\s+sung)\b")),
    ("forthcoming", re.compile(r"(?i)\b(?:chưa\s+có\s+hiệu\s+lực|sắp\s+có\s+hiệu\s+lực)\b")),
    ("in_force", re.compile(r"(?i)\b(?:còn\s+hiệu\s+lực|đang\s+có\s+hiệu\s+lực)\b")),
)


def _matches_domain(host: str, domain: str) -> bool:
    return host == domain or host.endswith("." + domain)


def validate_portal_url(url: str) -> str:
    """Validate that `url` strictly belongs to an official VN government legal portal.

    Rejects:
    - Non-http(s) schemes
    - SEO legal blogs (`thuvienphapluat.vn`, `luatvietnam.vn`, etc.)
    - Any non-allowlisted domain or spoofed host (e.g., `vbpl.vn.evil.com`)
    """
    cleaned = str(url or "").strip()
    parsed = urllib.parse.urlparse(cleaned)
    if parsed.scheme.lower() not in ("http", "https"):
        raise DomainRejectedError(
            cleaned,
            "",
            "invalid_scheme",
            f"Unsupported URL scheme {parsed.scheme!r}; only http/https official portals allowed.",
        )

    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host:
        raise DomainRejectedError(cleaned, "", "missing_host", "URL has no valid hostname.")

    for blocked in BLACKLISTED_SEO_LEGAL_DOMAINS:
        if _matches_domain(host, blocked):
            raise DomainRejectedError(
                cleaned,
                host,
                "rejected_seo_domain",
                f"Rejected blacklisted SEO legal site: {host} (official portals only).",
            )

    for allowed in OFFICIAL_LEGAL_DOMAINS:
        if _matches_domain(host, allowed):
            return cleaned

    raise DomainRejectedError(
        cleaned,
        host,
        "rejected_non_official_domain",
        f"Rejected non-official domain: {host} (allowed: {', '.join(sorted(OFFICIAL_LEGAL_DOMAINS))}).",
    )


def detect_document_status(body: str, default: str = "in_force") -> str:
    for status, pattern in STATUS_SIGNAL_PATTERNS:
        if pattern.search(body):
            return status
    return default


class _OfficialRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Ensure HTTP redirects cannot escape the official domain allowlist."""

    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> Any:
        validate_portal_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _default_live_fetcher(url: str, timeout: float = 10.0) -> FetchedPortalDocument:
    validated = validate_portal_url(url)
    opener = urllib.request.build_opener(_OfficialRedirectHandler)
    req = urllib.request.Request(
        validated,
        headers={"User-Agent": "NobitaxLegalWatchlist/0.1 (+https://nobitax.vn; official-portal-checker)"},
    )
    with opener.open(req, timeout=timeout) as resp:
        final_url = resp.geturl()
        validate_portal_url(final_url)
        raw = resp.read(2 * 1024 * 1024)  # Cap read at 2 MiB
        body = raw.decode("utf-8", errors="replace")
        return FetchedPortalDocument(
            url=validated,
            final_url=final_url,
            status_code=int(getattr(resp, "status", 200)),
            body=body,
        )


def verify_manifest_for_promotion(manifest_entry: dict[str, Any]) -> dict[str, Any]:
    """Enforce signed-manifest gate before any rule promotion (ARCHITECTURE_PLAN §4.2, F1.6-03)."""
    missing = [
        field_name
        for field_name in REQUIRED_MANIFEST_FIELDS
        if manifest_entry.get(field_name) in (None, "", [], {})
    ]
    if missing:
        return {
            "approved": False,
            "reason": "missing_manifest_fields",
            "missing_fields": missing,
        }

    tier = manifest_entry.get("tier")
    sets_figure = bool(manifest_entry.get("sets_figure", True))
    if sets_figure and tier != 1:
        return {
            "approved": False,
            "reason": "non_tier1_cannot_set_figure",
            "missing_fields": [],
        }

    return {"approved": True, "reason": "ok", "missing_fields": []}


class WatchlistChecker:
    """Dry-run, fixture-testable, and live official-portal watchlist checker."""

    def __init__(
        self,
        entries: tuple[WatchlistEntry, ...] | list[WatchlistEntry] = DEFAULT_WATCHLIST,
        *,
        fetcher: Callable[[str], FetchedPortalDocument] | None = None,
    ) -> None:
        self.entries = tuple(entries)
        self._fetcher = fetcher or _default_live_fetcher
        self.staged_queue: list[StagedChangeCandidate] = []

    def check(
        self,
        *,
        dry_run: bool = True,
        fixtures: dict[str, dict[str, Any]] | None = None,
        checked_at: str | None = None,
    ) -> dict[str, Any]:
        """Run watchlist checks and stage detected changes (NEVER auto-promotes)."""
        timestamp = checked_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        checked: list[dict[str, Any]] = []
        rejected: list[dict[str, Any]] = []
        newly_staged: list[dict[str, Any]] = []
        errors: list[dict[str, Any]] = []

        for entry in self.entries:
            try:
                validate_portal_url(entry.url)
            except DomainRejectedError as exc:
                rejected.append(
                    {
                        "act_id": entry.act_id,
                        "doc_number": entry.doc_number,
                        "url": entry.url,
                        "host": exc.host,
                        "code": exc.code,
                        "detail": str(exc),
                    }
                )
                continue

            if dry_run and fixtures is None:
                checked.append(
                    {
                        "act_id": entry.act_id,
                        "doc_number": entry.doc_number,
                        "url": entry.url,
                        "status": "dry_run_valid_official_url",
                        "auto_promoted": False,
                    }
                )
                continue

            try:
                if fixtures is not None:
                    if entry.url not in fixtures:
                        checked.append(
                            {
                                "act_id": entry.act_id,
                                "doc_number": entry.doc_number,
                                "url": entry.url,
                                "status": "skipped_not_in_fixture",
                                "auto_promoted": False,
                            }
                        )
                        continue
                    fx = fixtures[entry.url]
                    final_url = str(fx.get("final_url") or entry.url)
                    validate_portal_url(final_url)
                    doc = FetchedPortalDocument(
                        url=entry.url,
                        final_url=final_url,
                        status_code=int(fx.get("status_code", 200)),
                        body=str(fx.get("body") or ""),
                        detected_status=fx.get("detected_status"),
                    )
                else:
                    doc = self._fetcher(entry.url)
                    validate_portal_url(doc.final_url)
            except DomainRejectedError as exc:
                rejected.append(
                    {
                        "act_id": entry.act_id,
                        "doc_number": entry.doc_number,
                        "url": exc.url,
                        "host": exc.host,
                        "code": exc.code,
                        "detail": str(exc),
                    }
                )
                continue
            except Exception as exc:
                errors.append(
                    {
                        "act_id": entry.act_id,
                        "doc_number": entry.doc_number,
                        "url": entry.url,
                        "error": str(exc),
                    }
                )
                continue

            content_sha = hashlib.sha256(doc.body.encode("utf-8")).hexdigest()
            detected_status = doc.detected_status or detect_document_status(doc.body, default=entry.expected_status)

            reasons: list[str] = []
            if detected_status != entry.expected_status:
                reasons.append(f"status_changed:{entry.expected_status}->{detected_status}")
            if entry.last_sha256 is not None and content_sha != entry.last_sha256:
                reasons.append("content_hash_changed")
            if entry.last_sha256 is None and detected_status != "in_force":
                reasons.append(f"non_active_status:{detected_status}")

            if reasons:
                cand_id = hashlib.sha256(
                    f"{entry.act_id}:{content_sha}:{detected_status}".encode("utf-8")
                ).hexdigest()[:16]
                candidate = StagedChangeCandidate(
                    candidate_id=f"cand_{cand_id}",
                    act_id=entry.act_id,
                    doc_number=entry.doc_number,
                    source_url=doc.final_url,
                    source_sha256=content_sha,
                    change_reasons=tuple(reasons),
                    detected_status=detected_status,
                    previous_status=entry.expected_status,
                    gate="L1_human_review",
                    auto_promoted=False,
                    staged_at=timestamp,
                    manifest_template={
                        "source_sha256": content_sha,
                        "provision": entry.doc_number,
                        "effective_interval": None,
                        "applicability_interval": None,
                        "rounding_policy": None,
                        "reviewer": None,
                        "test_run": None,
                        "tier": entry.tier,
                    },
                )
                self.staged_queue.append(candidate)
                newly_staged.append(candidate.to_dict())

            checked.append(
                {
                    "act_id": entry.act_id,
                    "doc_number": entry.doc_number,
                    "url": doc.final_url,
                    "status_code": doc.status_code,
                    "source_sha256": content_sha,
                    "detected_status": detected_status,
                    "change_detected": bool(reasons),
                    "auto_promoted": False,
                }
            )

        return {
            "mode": "fixture" if fixtures is not None else ("dry_run" if dry_run else "live"),
            "checked_at": timestamp,
            "checked_count": len(checked),
            "rejected_count": len(rejected),
            "staged_count": len(newly_staged),
            "error_count": len(errors),
            "auto_promoted_count": 0,  # Hard invariant: NEVER auto-promotes
            "checked": checked,
            "rejected": rejected,
            "staged_candidates": newly_staged,
            "errors": errors,
        }
