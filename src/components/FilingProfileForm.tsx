"use client";

import { useEffect, useState } from "react";
import { Icon } from "./Icon";
import { useShell } from "./ShellContext";
import {
  getChecklist,
  lookupBusiness,
  saveFilingProfile,
  type FilingProfileView,
} from "./client/api";

/**
 * Pre-generation taxpayer administrative profile form (MST, taxpayer name, address,
 * managing tax authority, optional delay reason for `tax_rescue`).
 * Filling this eliminates `[CẦN BẠN ĐIỀN]` placeholders from all exported `.xlsx` & HTML/PDF packs.
 */
export function FilingProfileForm({
  entityId,
  defaultName,
  showDelayReason = false,
  onSaved,
}: {
  entityId: string;
  defaultName: string;
  showDelayReason?: boolean;
  onSaved?: (profile: FilingProfileView, complete: boolean) => void;
}) {
  const { toast } = useShell();
  const [taxpayerName, setTaxpayerName] = useState(defaultName);
  const [taxCode, setTaxCode] = useState("");
  const [businessAddress, setBusinessAddress] = useState("");
  const [taxAuthority, setTaxAuthority] = useState("");
  const [delayReason, setDelayReason] = useState("");
  const [complete, setComplete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getChecklist(entityId)
      .then((view) => {
        if (cancelled) return;
        if (view.filingProfile) {
          setTaxpayerName(view.filingProfile.taxpayerName || defaultName);
          setTaxCode(view.filingProfile.taxCode || "");
          setBusinessAddress(view.filingProfile.businessAddress || "");
          setTaxAuthority(view.filingProfile.taxAuthority || "");
          setDelayReason(view.filingProfile.delayReason || "");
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
    const clean = taxCode.trim();
    if (clean.length < 10 || lookingUp) return;
    setLookingUp(true);
    try {
      const res = await lookupBusiness(clean);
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
      const res = await saveFilingProfile({
        entityId,
        taxpayerName,
        taxCode,
        businessAddress,
        taxAuthority,
        ...(showDelayReason && delayReason.trim() ? { delayReason: delayReason.trim() } : {}),
      });
      setComplete(res.filingProfileComplete);
      onSaved?.(res.filingProfile, res.filingProfileComplete);
      toast("Đã lưu thông tin hành chính — bộ hồ sơ xuất ra sẽ điền sẵn 100%.");
    } catch {
      toast("Vui lòng kiểm tra lại MST (ít nhất 10 chữ số) và các ô bắt buộc.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={(e) => void handleSave(e)}
      className="rounded-2xl p-4"
      style={{ background: "var(--surf2)", border: "1px solid var(--line)" }}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <b style={{ fontSize: 14 }}>Thông tin điền sẵn lên tờ khai (không để trống)</b>
        <span className={`nx-bdg ${complete ? "ok" : "warn"}`}>
          {complete ? "Đã điền sẵn 100%" : "Điền trước khi tạo file"}
        </span>
      </div>
      <p className="nx-cap mb-3">
        Điền một lần cho hồ sơ này để Nobi xuất file Excel, tờ khai eTax và Công văn sẵn sàng đối chiếu &amp; nộp ngay.
      </p>

      <div className="grid gap-2.5">
        <div>
          <label className="nx-lbl">Mã số thuế (10 chữ số)</label>
          <div className="mt-1 flex items-center gap-2">
            <input
              className="nx-inp min-w-0 flex-1 tabular-nums"
              value={taxCode}
              onChange={(e) => setTaxCode(e.target.value)}
              placeholder="Ví dụ: 0109123456"
              required
              minLength={10}
              maxLength={14}
            />
            <button
              type="button"
              className="nx-btn nx-btn-o sm shrink-0 whitespace-nowrap"
              disabled={taxCode.trim().length < 10 || lookingUp}
              onClick={() => void handleLookupMst()}
            >
              {lookingUp ? "Đang tra..." : "Tra cứu MST"}
            </button>
          </div>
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

        <div className="grid gap-2.5 sm:grid-cols-2">
          <div>
            <label className="nx-lbl">Địa chỉ kinh doanh / cư trú</label>
            <input
              className="nx-inp mt-1"
              value={businessAddress}
              onChange={(e) => setBusinessAddress(e.target.value)}
              placeholder="Số nhà, phường/xã, quận/huyện, tỉnh/TP"
              required
            />
          </div>
          <div>
            <label className="nx-lbl">Cơ quan thuế quản lý</label>
            <input
              className="nx-inp mt-1"
              value={taxAuthority}
              onChange={(e) => setTaxAuthority(e.target.value)}
              placeholder="Ví dụ: Chi cục Thuế Quận 1"
              required
            />
          </div>
        </div>

        {showDelayReason ? (
          <div>
            <label className="nx-lbl">Lý do nộp chậm / khai bổ sung (để soạn Công văn giải trình)</label>
            <textarea
              className="nx-inp mt-1"
              rows={2}
              value={delayReason}
              onChange={(e) => setDelayReason(e.target.value)}
              placeholder="Ví dụ: Sót doanh thu chuyển khoản từ sàn TMĐT quý 3 và chủ động rà soát kê khai bổ sung."
            />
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
