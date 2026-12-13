"use client";

import { useEffect, useState } from "react";
import type { EntityType } from "@/lib/db";
import { Icon } from "./Icon";
import { useShell } from "./ShellContext";
import {
  ApiError,
  getChecklist,
  lookupBusiness,
  saveFilingProfile,
  type FilingProfileView,
  type OverduePeriodWire,
} from "./client/api";

const HKD_CATEGORY_OPTIONS: ReadonlyArray<{
  value: NonNullable<FilingProfileView["hkdCategory"]>;
  label: string;
}> = [
  { value: "distribution", label: "Phân phối, bán lẻ hàng hóa / TMĐT (GTGT 1%, TNCN 0,5%)" },
  { value: "services", label: "Dịch vụ, xây dựng không bao thầu NVL (GTGT 5%, TNCN 2%)" },
  { value: "production", label: "Sản xuất, vận tải, dịch vụ gắn hàng hóa (GTGT 3%, TNCN 1,5%)" },
  { value: "rental_agency", label: "Cho thuê tài sản, đại lý bảo hiểm/xổ số (GTGT 5%, TNCN 5%)" },
  { value: "digital_content", label: "Nội dung thông tin số / sản phẩm phần mềm số (GTGT 5%, TNCN 5%)" },
  { value: "other", label: "Hoạt động kinh doanh khác (GTGT 2%, TNCN 1%)" },
];

const RESCUE_PERIOD_OPTIONS = [
  { key: "2025-Q1", year: 2025, label: "Quý 1/2025" },
  { key: "2025-Q2", year: 2025, label: "Quý 2/2025" },
  { key: "2025-Q3", year: 2025, label: "Quý 3/2025" },
  { key: "2025-Q4", year: 2025, label: "Quý 4/2025" },
  { key: "2025", year: 2025, label: "Cả năm 2025" },
  { key: "2026-Q1", year: 2026, label: "Quý 1/2026" },
  { key: "2026-Q2", year: 2026, label: "Quý 2/2026" },
  { key: "2026-Q3", year: 2026, label: "Quý 3/2026" },
  { key: "2026-Q4", year: 2026, label: "Quý 4/2026" },
] as const;

/**
 * Pre-generation taxpayer profile form (v2):
 * - Supports 12-digit personal ID (`Số định danh cá nhân` per TT 86/2024), 10-digit MST, or 10-3 branch MST.
 * - Never sends 12-digit personal IDs to public business MST lookup (RV-4).
 * - Captures HKD sector category & explicit residency (TA-4, TA-5) + structured 2025–2026 overdue periods for `tax_rescue` (TA-6).
 * - Eliminates `[CẦN BẠN ĐIỀN]` placeholders from exported `.xlsx` & HTML dossiers (TA-7).
 */
export function FilingProfileForm({
  entityId,
  entityType = "hkd",
  defaultName,
  showDelayReason = false,
  onSaved,
}: {
  entityId: string;
  entityType?: EntityType;
  defaultName: string;
  showDelayReason?: boolean;
  onSaved?: (profile: FilingProfileView, complete: boolean) => void;
}) {
  const { toast } = useShell();
  const [taxpayerName, setTaxpayerName] = useState(defaultName);
  const [taxCode, setTaxCode] = useState("");
  const [businessAddress, setBusinessAddress] = useState("");
  const [taxAuthority, setTaxAuthority] = useState("");
  const [hkdCategory, setHkdCategory] =
    useState<NonNullable<FilingProfileView["hkdCategory"]>>("distribution");
  const [resident, setResident] = useState<boolean>(true);
  const [bankName, setBankName] = useState("");
  const [bankAccountNumber, setBankAccountNumber] = useState("");
  const [delayReason, setDelayReason] = useState("");

  // Structured overdue period input for `tax_rescue` (2025–2026 only, RV-8)
  const [periodKey, setPeriodKey] = useState("2025-Q3");
  const [overdueKind, setOverdueKind] =
    useState<OverduePeriodWire["kind"]>("never_filed");
  const [plannedPaymentDate, setPlannedPaymentDate] = useState("2026-12-15");
  const [inspectionStatus, setInspectionStatus] =
    useState<OverduePeriodWire["inspectionStatus"]>("none");

  const [complete, setComplete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);

  const trimmedTaxCode = taxCode.trim().replace(/\s+/g, "");
  const isPersonalId12 = /^\d{12}$/.test(trimmedTaxCode);
  const canLookupBusinessMst = /^\d{10}(-?\d{3})?$/.test(trimmedTaxCode);

  useEffect(() => {
    let cancelled = false;
    getChecklist(entityId)
      .then((view) => {
        if (cancelled) return;
        if (view.filingProfile) {
          const fp = view.filingProfile;
          setTaxpayerName(fp.taxpayerName || defaultName);
          setTaxCode(fp.taxCode || "");
          setBusinessAddress(fp.businessAddress || "");
          setTaxAuthority(fp.taxAuthority || "");
          if (fp.hkdCategory) setHkdCategory(fp.hkdCategory);
          if (typeof fp.resident === "boolean") setResident(fp.resident);
          setBankName(fp.bankName || "");
          setBankAccountNumber(fp.bankAccountNumber || "");
          setDelayReason(fp.delayReason || "");
          if (fp.overduePeriods && fp.overduePeriods[0]) {
            setPeriodKey(fp.overduePeriods[0].periodKey);
            setOverdueKind(fp.overduePeriods[0].kind);
            setPlannedPaymentDate(fp.overduePeriods[0].plannedPaymentDate);
            setInspectionStatus(fp.overduePeriods[0].inspectionStatus);
          }
          setComplete(Boolean(view.filingProfileComplete));
        } else {
          setTaxpayerName(defaultName);
          setComplete(false);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [entityId, defaultName]);

  async function handleLookupMst() {
    if (!canLookupBusinessMst || lookingUp) return;
    setLookingUp(true);
    try {
      const res = await lookupBusiness(trimmedTaxCode);
      const rec = res.result.record;
      if (rec) {
        if (rec.legalName) setTaxpayerName(rec.legalName);
        if (rec.managingTaxAuthority) setTaxAuthority(rec.managingTaxAuthority);
        toast("Đã điền sẵn thông tin từ tra cứu MST công khai.");
      } else {
        toast("Không tìm thấy MST này trên dữ liệu công khai, bạn nhập tay giúp Nobi nhé.");
      }
    } catch {
      toast("Chưa tra cứu được MST lúc này, bạn nhập tay giúp Nobi nhé.");
    } finally {
      setLookingUp(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const selectedPeriod =
        RESCUE_PERIOD_OPTIONS.find((p) => p.key === periodKey) ??
        RESCUE_PERIOD_OPTIONS[2];
      const overduePeriods: OverduePeriodWire[] | undefined = showDelayReason
        ? [
            {
              periodKey: selectedPeriod.key,
              taxYear: selectedPeriod.year,
              obligation:
                entityType === "salaried" || entityType === "freelancer"
                  ? "pit_finalization"
                  : "hkd_return",
              regime:
                entityType === "salaried" || entityType === "freelancer"
                  ? "pit_self_finalization"
                  : "ke_khai",
              kind: overdueKind,
              plannedFilingDate: plannedPaymentDate,
              plannedPaymentDate,
              inspectionStatus,
            },
          ]
        : undefined;

      const res = await saveFilingProfile({
        entityId,
        taxpayerName,
        taxCode: trimmedTaxCode,
        businessAddress,
        taxAuthority,
        ...(entityType === "hkd" ? { hkdCategory, resident } : { resident }),
        ...(bankName.trim() ? { bankName: bankName.trim() } : {}),
        ...(bankAccountNumber.trim()
          ? { bankAccountNumber: bankAccountNumber.trim() }
          : {}),
        ...(showDelayReason && delayReason.trim()
          ? { delayReason: delayReason.trim() }
          : {}),
        ...(overduePeriods ? { overduePeriods } : {}),
      });
      setComplete(res.filingProfileComplete);
      onSaved?.(res.filingProfile, res.filingProfileComplete);
      toast("Đã lưu thông tin tờ khai — hồ sơ xuất ra sẽ điền sẵn 100%.");
    } catch (err) {
      const msg =
        err instanceof ApiError && err.message
          ? err.message
          : "Vui lòng kiểm tra lại Số định danh (12 số) / MST (10 hoặc 13 số) và các ô bắt buộc.";
      toast(msg);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      id="ho-so-hanh-chinh"
      onSubmit={(e) => void handleSave(e)}
      className="min-w-0 overflow-hidden rounded-2xl p-4"
      style={{ background: "var(--surf2)", border: "1px solid var(--line)" }}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <b style={{ fontSize: 14 }}>Thông tin điền sẵn lên tờ khai (không để trống)</b>
        <span className={`nx-bdg ${complete ? "ok" : "warn"}`}>
          {complete ? "Đã lưu thông tin" : "Cần điền trước khi mua"}
        </span>
      </div>
      <p className="nx-cap mb-3">
        Điền một lần cho hồ sơ này để Nobi tính đúng thuế suất ngành nghề và xuất sẵn bảng đối chiếu không còn ô trống.
      </p>

      <div className="grid min-w-0 gap-2.5 [&>*]:min-w-0">
        <div>
          <label className="nx-lbl">Số định danh cá nhân (12 số) hoặc MST (10 / 13 số)</label>
          <div className="mt-1 flex items-center gap-2">
            <input
              className="nx-inp min-w-0 flex-1 tabular-nums"
              value={taxCode}
              onChange={(e) => setTaxCode(e.target.value)}
              placeholder="Ví dụ: 079092001234 hoặc 0109123456"
              required
              minLength={10}
              maxLength={14}
            />
            <button
              type="button"
              className="nx-btn nx-btn-o sm shrink-0 whitespace-nowrap"
              disabled={!canLookupBusinessMst || lookingUp}
              title={
                isPersonalId12
                  ? "Số định danh cá nhân 12 số không gửi qua tra cứu MST doanh nghiệp công khai."
                  : undefined
              }
              onClick={() => void handleLookupMst()}
            >
              {lookingUp ? "Đang tra..." : "Tra cứu MST"}
            </button>
          </div>
          {isPersonalId12 ? (
            <p className="nx-cap mt-1">
              Đã nhận diện Số định danh cá nhân 12 số (áp dụng từ 01/07/2025 theo TT 86/2024). Nobi bảo mật nội bộ và không gửi số này ra tra cứu công khai.
            </p>
          ) : null}
        </div>

        <div>
          <label className="nx-lbl">Tên người nộp thuế / Hộ kinh doanh</label>
          <input
            className="nx-inp mt-1"
            value={taxpayerName}
            onChange={(e) => setTaxpayerName(e.target.value)}
            placeholder="Nguyễn Văn A / HKD Quán Cà Phê..."
            required
          />
        </div>

        <div className="grid min-w-0 gap-2.5 sm:grid-cols-2 [&>*]:min-w-0">
          <div>
            <label className="nx-lbl">Địa chỉ kinh doanh / cư trú</label>
            <input
              className="nx-inp mt-1"
              value={businessAddress}
              onChange={(e) => setBusinessAddress(e.target.value)}
              placeholder="Số nhà, phường/xã, tỉnh/thành phố"
              required
            />
          </div>
          <div>
            <label className="nx-lbl">Cơ quan thuế quản lý trực tiếp</label>
            <input
              className="nx-inp mt-1"
              value={taxAuthority}
              onChange={(e) => setTaxAuthority(e.target.value)}
              placeholder="Ví dụ: Thuế cơ sở Quận 1 — Thuế TP.HCM"
              required
            />
          </div>
        </div>

        {entityType === "hkd" ? (
          <div className="grid min-w-0 gap-2.5 sm:grid-cols-2 [&>*]:min-w-0">
            <div>
              <label className="nx-lbl">Nhóm ngành nghề chính (tính thuế suất)</label>
              <select
                className="nx-inp mt-1 w-full max-w-full min-w-0 truncate"
                value={hkdCategory}
                onChange={(e) =>
                  setHkdCategory(e.target.value as NonNullable<FilingProfileView["hkdCategory"]>)
                }
              >
                {HKD_CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="nx-lbl">Tình trạng cư trú thuế tại Việt Nam</label>
              <select
                className="nx-inp mt-1 w-full max-w-full min-w-0 truncate"
                value={resident ? "yes" : "no"}
                onChange={(e) => setResident(e.target.value === "yes")}
              >
                <option value="yes">Cá nhân cư trú tại Việt Nam</option>
                <option value="no">Không cư trú (không hưởng giảm NĐ 398/2026)</option>
              </select>
            </div>
          </div>
        ) : null}

        <div className="grid min-w-0 gap-2.5 sm:grid-cols-2 [&>*]:min-w-0">
          <div>
            <label className="nx-lbl">Ngân hàng (tùy chọn)</label>
            <input
              className="nx-inp mt-1"
              value={bankName}
              onChange={(e) => setBankName(e.target.value)}
              placeholder="Ví dụ: Vietcombank, Techcombank..."
            />
          </div>
          <div>
            <label className="nx-lbl">Số tài khoản nhận tiền / hoàn thuế (tùy chọn)</label>
            <input
              className="nx-inp mt-1 tabular-nums"
              value={bankAccountNumber}
              onChange={(e) => setBankAccountNumber(e.target.value)}
              placeholder="6–20 chữ số"
            />
          </div>
        </div>

        {showDelayReason ? (
          <div
            className="grid gap-2.5 rounded-xl p-3"
            style={{ background: "var(--surf)", border: "1px solid var(--line)" }}
          >
            <b style={{ fontSize: 13 }}>Thông tin kỳ tồn đọng (2025–2026)</b>
            <div className="grid min-w-0 gap-2.5 sm:grid-cols-2 [&>*]:min-w-0">
              <div>
                <label className="nx-lbl">Kỳ cần xử lý</label>
                <select
                  className="nx-inp mt-1"
                  value={periodKey}
                  onChange={(e) => setPeriodKey(e.target.value)}
                >
                  {RESCUE_PERIOD_OPTIONS.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="nx-lbl">Tình trạng tờ khai kỳ này</label>
                <select
                  className="nx-inp mt-1"
                  value={overdueKind}
                  onChange={(e) =>
                    setOverdueKind(e.target.value as OverduePeriodWire["kind"])
                  }
                >
                  <option value="never_filed">Chưa từng nộp tờ khai (nộp lần đầu quá hạn)</option>
                  <option value="filed_understated">Đã nộp tờ khai nhưng thiếu doanh thu / thuế</option>
                  <option value="filed_paid_late">Đã nộp tờ khai đúng, chỉ chậm nộp tiền</option>
                </select>
              </div>
            </div>
            <div className="grid min-w-0 gap-2.5 sm:grid-cols-2 [&>*]:min-w-0">
              <div>
                <label className="nx-lbl">Ngày dự kiến nộp tiền</label>
                <input
                  type="date"
                  className="nx-inp mt-1 tabular-nums"
                  value={plannedPaymentDate}
                  onChange={(e) => setPlannedPaymentDate(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className="nx-lbl">Tình trạng kiểm tra từ cơ quan thuế</label>
                <select
                  className="nx-inp mt-1"
                  value={inspectionStatus}
                  onChange={(e) =>
                    setInspectionStatus(
                      e.target.value as OverduePeriodWire["inspectionStatus"],
                    )
                  }
                >
                  <option value="none">Chưa có thông báo kiểm tra</option>
                  <option value="notice_received">Đã nhận thông báo / giấy mời giải trình</option>
                  <option value="decision_announced">Đã công bố quyết định thanh tra / kiểm tra</option>
                </select>
              </div>
            </div>
            <div>
              <label className="nx-lbl">
                Lý do trình bày (nguyên văn của bạn — Nobi không gửi mục này cho AI)
              </label>
              <textarea
                className="nx-inp mt-1"
                rows={2}
                value={delayReason}
                onChange={(e) => setDelayReason(e.target.value)}
                placeholder="Ví dụ: Sót doanh thu chuyển khoản từ sàn TMĐT quý 3 và chủ động rà soát khắc phục."
              />
            </div>
          </div>
        ) : null}

        <button
          type="submit"
          disabled={saving}
          className="nx-btn nx-btn-o sm justify-self-start"
        >
          <Icon name="check" size="sm" />
          {saving ? "Đang lưu..." : complete ? "Cập nhật thông tin tờ khai" : "Lưu thông tin điền sẵn"}
        </button>
      </div>
    </form>
  );
}
