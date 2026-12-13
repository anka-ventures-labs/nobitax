"""Tests for official-portal legal watchlist checker & SEO-domain rejection."""

from __future__ import annotations

import hashlib

import pytest

from legal.watchlist import (
    DEFAULT_WATCHLIST,
    DomainRejectedError,
    WatchlistChecker,
    WatchlistEntry,
    validate_portal_url,
    verify_manifest_for_promotion,
)


@pytest.mark.parametrize(
    "official_url",
    [
        "https://vbpl.vn/TW/Pages/vbpq-toanvan.aspx?ItemID=1092025",
        "https://vanban.chinhphu.vn/?pageid=27160&docid=3982026",
        "https://mof.gov.vn/webcenter/portal/btc/r/lvtc/vbpl/152-2025-tt-btc",
        "https://www.gdt.gov.vn/wps/portal",
        "https://tracuunnt.gdt.gov.vn/tcnnt/mstdn.jsp",
    ],
)
def test_validate_portal_url_accepts_official_domains(official_url: str) -> None:
    assert validate_portal_url(official_url) == official_url


@pytest.mark.parametrize(
    "seo_url",
    [
        "https://thuvienphapluat.vn/van-ban/Thue-Phi-Le-Phi/Luat-Thue-TNCN.aspx",
        "https://m.thuvienphapluat.vn/van-ban/123",
        "https://luatvietnam.vn/thue/nghi-dinh-68-2026.html",
        "https://lawnet.vn/vb/nghi-dinh-398-2026.html",
        "https://thukyluat.vn/vb/thong-tu-152-2025.html",
        "https://luatminhkhue.vn/thue-ho-kinh-doanh.aspx",
    ],
)
def test_validate_portal_url_rejects_blacklisted_seo_blogs(seo_url: str) -> None:
    with pytest.raises(DomainRejectedError) as exc_info:
        validate_portal_url(seo_url)
    assert exc_info.value.code == "rejected_seo_domain"


@pytest.mark.parametrize(
    "bad_url,expected_code",
    [
        ("https://vbpl.vn.evil.com/fake", "rejected_non_official_domain"),
        ("https://fakevbpl.vn/doc", "rejected_non_official_domain"),
        ("https://example.org/law", "rejected_non_official_domain"),
        ("file:///etc/passwd", "invalid_scheme"),
        ("javascript:alert(1)", "invalid_scheme"),
    ],
)
def test_validate_portal_url_rejects_spoofed_and_non_official_urls(bad_url: str, expected_code: str) -> None:
    with pytest.raises(DomainRejectedError) as exc_info:
        validate_portal_url(bad_url)
    assert exc_info.value.code == expected_code


def test_watchlist_checker_fixture_stages_changes_without_auto_promotion_and_rejects_seo() -> None:
    prev_body = "Nghị định 68/2026/NĐ-CP — Trạng thái: Còn hiệu lực."
    prev_sha = hashlib.sha256(prev_body.encode("utf-8")).hexdigest()

    entries = [
        WatchlistEntry(
            act_id="vn:decree:68/2026/ND-CP",
            doc_number="68/2026/NĐ-CP",
            title="Nghị định 68/2026",
            url="https://vanban.chinhphu.vn/doc/68-2026",
            expected_status="in_force",
            last_sha256=prev_sha,
        ),
        WatchlistEntry(
            act_id="vn:seo:bad",
            doc_number="BAD-SEO",
            title="SEO blog entry must be rejected",
            url="https://thuvienphapluat.vn/van-ban/bad",
        ),
        WatchlistEntry(
            act_id="vn:redirect:bad",
            doc_number="REDIRECT-SEO",
            title="Official URL redirecting to SEO blog must be rejected",
            url="https://vbpl.vn/redirect-test",
        ),
    ]

    fixtures = {
        "https://vanban.chinhphu.vn/doc/68-2026": {
            "status_code": 200,
            "body": "Nghị định 68/2026/NĐ-CP — Trạng thái: Hết hiệu lực một phần (sửa đổi, bổ sung bởi NĐ 141/2026).",
        },
        "https://vbpl.vn/redirect-test": {
            "status_code": 200,
            "final_url": "https://luatvietnam.vn/hijacked",
            "body": "Redirected to SEO site",
        },
    }

    checker = WatchlistChecker(entries)
    report = checker.check(dry_run=False, fixtures=fixtures, checked_at="2026-12-13T10:00:00Z")

    assert report["mode"] == "fixture"
    assert report["auto_promoted_count"] == 0
    assert report["rejected_count"] == 2
    assert {r["code"] for r in report["rejected"]} == {"rejected_seo_domain"}

    assert report["staged_count"] == 1
    staged = report["staged_candidates"][0]
    assert staged["act_id"] == "vn:decree:68/2026/ND-CP"
    assert staged["detected_status"] == "partially_amended"
    assert staged["gate"] == "L1_human_review"
    assert staged["auto_promoted"] is False
    assert "status_changed:in_force->partially_amended" in staged["change_reasons"]
    assert "content_hash_changed" in staged["change_reasons"]
    assert staged["manifest_template"]["reviewer"] is None  # Waits for human sign-off!


def test_default_watchlist_dry_run_all_official_and_manifest_gate_f1_6_03() -> None:
    checker = WatchlistChecker(DEFAULT_WATCHLIST)
    dry = checker.check(dry_run=True, checked_at="2026-12-13T10:00:00Z")
    assert dry["checked_count"] == len(DEFAULT_WATCHLIST)
    assert dry["rejected_count"] == 0
    assert dry["auto_promoted_count"] == 0

    # F1.6-03: missing reviewer/test_run refuses promotion
    incomplete_manifest = {
        "source_sha256": "a" * 64,
        "provision": "NĐ 398/2026/NĐ-CP Đ.2",
        "effective_interval": "2026-10-29..",
        "applicability_interval": "2026..2027",
        "rounding_policy": "half_up_vnd",
        "reviewer": None,
        "test_run": "ci-123",
        "tier": 1,
    }
    res_bad = verify_manifest_for_promotion(incomplete_manifest)
    assert res_bad["approved"] is False
    assert "reviewer" in res_bad["missing_fields"]

    # Tier 2 cannot set tax figures
    tier2_manifest = {**incomplete_manifest, "reviewer": "counsel-vn@nobitax.vn", "tier": 2, "sets_figure": True}
    assert verify_manifest_for_promotion(tier2_manifest)["approved"] is False

    # Complete signed Tier 1 manifest passes
    ok_manifest = {**incomplete_manifest, "reviewer": "counsel-vn@nobitax.vn", "tier": 1}
    assert verify_manifest_for_promotion(ok_manifest)["approved"] is True
