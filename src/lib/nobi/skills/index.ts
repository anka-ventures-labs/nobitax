/**
 * Compiled 12-Skill Index for Nobi (PRODUCT_AND_TOOLS.md §3.7 & ARCHITECTURE_PLAN.md §6.2).
 * Every skill holds procedure & judgement ONLY — zero hard-coded tax rates, thresholds,
 * dates, or article numbers (all statutory facts arrive from tools as typed ClaimRecords).
 * Fixed deterministic ordering preserves prompt-cache prefix byte stability.
 */

export interface CompiledSkill {
  readonly name: SkillName;
  readonly title: string;
  readonly useWhen: string;
  readonly directsTools: readonly string[];
  readonly body: string;
}

export type SkillName =
  | "document-retrieval-coach"
  | "e-invoice"
  | "external-vn-tax-portals"
  | "hkd-books-and-reconciliation"
  | "hkd-filing-and-forms"
  | "hkd-thresholds-and-methods"
  | "late-filing-and-rescue"
  | "nobi-boundaries"
  | "nobitax-app-navigation"
  | "pit-finalization"
  | "pit-salary-and-deductions"
  | "platform-sellers-and-creators"
  | "rental-income"
  | "risk-explainer";

export const COMPILED_SKILLS: readonly CompiledSkill[] = Object.freeze([
  {
    name: "document-retrieval-coach",
    title: "Document Retrieval Coach",
    useWhen: "The user does not have or cannot find a required tax file or has checklist gaps",
    directsTools: ["get_retrieval_guide", "get_evidence_checklist"],
    body: [
      "# Document Retrieval Coach",
      "1. Call `get_evidence_checklist` to identify exact missing source-periods, unmatched sources, or blurry confirmation fields.",
      "2. Call `get_retrieval_guide` for one missing file at a time, starting with the source the user can access most easily.",
      "3. Never guess blurry digits or replace a missing withholding certificate with zero.",
      "4. An empty period is declared only via the user's own checklist button when no conflicting transactions exist.",
      "5. End with one clear next step.",
    ].join("\n"),
  },
  {
    name: "e-invoice",
    title: "E-Invoice Obligation and Verification",
    useWhen: "E-invoice obligation, registration deadlines, or checking an uploaded XML invoice",
    directsTools: ["check_invoice", "calc_late_penalty", "search_legal_corpus", "lookup_legal_provision"],
    body: [
      "# E-Invoice Obligation and Verification",
      "1. Call `lookup_legal_provision` or `search_legal_corpus` for current e-invoice obligations and registration grace periods.",
      "2. Call `check_invoice` for an uploaded XML invoice in the active entity scope.",
      "3. State clearly that a consistent XML file does not query the tax authority and is not proof of registration.",
      "4. If registration is overdue, call `calc_late_penalty` for estimated penalty ranges.",
      "5. End with one clear next step.",
    ].join("\n"),
  },
  {
    name: "external-vn-tax-portals",
    title: "External Vietnam Tax Portals & Apps Guide",
    useWhen: "Step-by-step instructions inside eTax Mobile, thuedientu.gdt.gov.vn, HTKK, Shopee Seller Centre, or TikTok Shop Seller Center",
    directsTools: ["get_retrieval_guide", "get_tax_calendar"],
    body: [
      "# External Vietnam Tax Portals & Apps",
      "1. Give exact click-by-click menu paths for eTax Mobile (VNeID login -> Tra cứu nghĩa vụ thuế / Hộ, cá nhân kinh doanh -> Khai thuế 01/CNKD / Hỗ trợ quyết toán thuế TNCN 02/QTT-TNCN -> OTP), HTKK + thuedientu.gdt.gov.vn (Khai bổ sung 01/KHBS -> Kết xuất XML -> Nộp tờ khai XML), Shopee Seller Centre (Tài chính -> Doanh thu -> Xuất báo cáo), and TikTok Shop Seller Center (Tài chính -> Giao dịch -> Đã quyết toán -> Xuất).",
      "2. Never ask for or accept passwords, PINs, or OTP codes.",
      "3. Note when users should ask their employer HR/accounting to fix 05/QTT-TNCN before submitting 02/QTT-TNCN.",
      "4. End with one clear next step.",
    ].join("\n"),
  },
  {
    name: "hkd-books-and-reconciliation",
    title: "HKD Books and Reconciliation",
    useWhen: "HKD accounting ledgers and matching bank statements, marketplace reports, and books",
    directsTools: ["get_reconciliation", "get_evidence_checklist"],
    body: [
      "# HKD Books and Reconciliation",
      "1. Call `get_evidence_checklist` to inspect missing periods, unmatched sources, and blurry confirmation fields.",
      "2. Call `get_reconciliation` when books, bank statements, and platform reports are present.",
      "3. Never count unclassified bank deposits as revenue and never silently ignore them; ask the user to classify them.",
      "4. End with one clear next step.",
    ].join("\n"),
  },
  {
    name: "hkd-filing-and-forms",
    title: "HKD Filing and Forms",
    useWhen: "Which HKD tax return applies, filing deadlines, and eTax Mobile / HTKK preparation",
    directsTools: ["get_tax_calendar", "lookup_legal_provision", "get_retrieval_guide"],
    body: [
      "# HKD Filing and Forms",
      "1. Call `get_tax_calendar` and `lookup_legal_provision` to get active form codes and shifted deadlines.",
      "2. Take every form code and date from tool claims; never quote from memory.",
      "3. Use `get_retrieval_guide` for software steps; never describe an app screen outside a verified guide.",
      "4. End with one clear next step.",
    ].join("\n"),
  },
  {
    name: "hkd-thresholds-and-methods",
    title: "HKD Thresholds and Methods",
    useWhen: "HKD revenue bands, applicable taxes, and comparing percentage vs profit tax methods",
    directsTools: ["calc_hkd_tax", "search_legal_corpus"],
    body: [
      "# HKD Thresholds and Methods",
      "1. Ask whether the user has other business activities in the same tax year and confirm residency before computing.",
      "2. Call `calc_hkd_tax` (single or compare mode) and `search_legal_corpus`; never compute in prose.",
      "3. Keep VAT and PIT lines separate (base, relief, withholding, due); never apply business PIT relief to VAT.",
      "4. State break-even profit, multi-year profit-method lock-in, and heavier ledger duties with every comparison.",
      "5. End with one clear next step.",
    ].join("\n"),
  },
  {
    name: "late-filing-and-rescue",
    title: "Late Filing and Penalty Guidance",
    useWhen: "Missed deadlines, tax authority notices, late-payment interest, or self-correction",
    directsTools: ["calc_late_penalty", "search_legal_corpus", "lookup_legal_provision"],
    body: [
      "# Late Filing and Penalty Guidance",
      "1. Lead with the single most urgent action.",
      "2. Call `calc_late_penalty` and legal tools; present penalty bands as estimates, never promises.",
      "3. Suggest a licensed Tax Agent or chief accountant for inspections or long overdue periods.",
      "4. Never promise penalty waivers or guarantee zero fines.",
      "5. End with one clear next step.",
    ].join("\n"),
  },
  {
    name: "nobi-boundaries",
    title: "Nobi Boundaries and Safety",
    useWhen: "Requests to guarantee no penalty, file on the user's behalf, hide income, or share passwords/OTPs",
    directsTools: [],
    body: [
      "# Nobi Boundaries and Safety",
      "1. Decline plainly and respectfully without lecturing.",
      "2. Never answer a guarantee request with reassurance or green wording.",
      "3. Never ask for or accept eTax, VNeID, or banking passwords or OTPs.",
      "4. Offer lawful reference research, deterministic calculations on confirmed figures, and draft preparation.",
      "5. End with one clear next step.",
    ].join("\n"),
  },
  {
    name: "nobitax-app-navigation",
    title: "Nobitax App Navigation & Self-Guidance",
    useWhen: "User asks how to use Nobitax, where to upload files, switch entities, view reports, or manage privacy/consent",
    directsTools: ["get_evidence_checklist", "get_deliverable_status"],
    body: [
      "# Nobitax App Navigation & Self-Guidance",
      "1. Use ONLY the verified Nobitax navigation map provided in the turn context.",
      "2. Point users to the direct upload button in chat (or `+` -> Tải ảnh & chứng từ), Kho hồ sơ (`/kho-ho-so`), Tài khoản (`/profile`), or Quyền riêng tư (`/profile/privacy`).",
      "3. Never invent routes, external hotlines, or support bots, and never mention paid packages on commerce-free surfaces.",
      "4. End with one clear next step.",
    ].join("\n"),
  },
  {
    name: "pit-finalization",
    title: "PIT Annual Finalization",
    useWhen: "Whether the user must self-finalize PIT, refunds, or multi-payer annual finalization",
    directsTools: ["calc_pit_finalization", "get_evidence_checklist"],
    body: [
      "# PIT Annual Finalization",
      "1. Decide finalization duty first using `calc_pit_finalization`, then compute balance due or refundable.",
      "2. Call `get_evidence_checklist` to check withholding certificates; a missing certificate is a gap, never zero.",
      "3. Preserve polarity (due versus refund) exactly from tool claims.",
      "4. End with one clear next step.",
    ].join("\n"),
  },
  {
    name: "pit-salary-and-deductions",
    title: "PIT Salary and Deductions",
    useWhen: "Monthly or annual salary PIT, family/dependent deductions, or HKD staff payroll withholding",
    directsTools: ["calc_salary_pit", "search_legal_corpus", "lookup_legal_provision"],
    body: [
      "# PIT Salary and Deductions",
      "1. Always pass the exact tax year asked about to `calc_salary_pit`; never mix rules across tax years.",
      "2. Echo user-stated obsolete rules only as user statements; render active statutory figures from tool claims.",
      "3. End with one clear next step.",
    ].join("\n"),
  },
  {
    name: "platform-sellers-and-creators",
    title: "Platform Sellers and Creators",
    useWhen: "E-commerce marketplaces, affiliate commissions, and digital creator income",
    directsTools: ["calc_hkd_tax", "propose_declared_fact", "search_legal_corpus", "lookup_legal_provision"],
    body: [
      "# Platform Sellers and Creators",
      "1. Classify income nature before any calculation.",
      "2. Label official-letter guidance clearly as guidance tier.",
      "3. Reconcile platform-withheld VAT and PIT separately; never quote a refund without a withholding statement.",
      "4. End with one clear next step.",
    ].join("\n"),
  },
  {
    name: "rental-income",
    title: "Rental Income Tax",
    useWhen: "Property, house, or premises rental income taxes and deadlines",
    directsTools: ["calc_rental_tax", "get_tax_calendar"],
    body: [
      "# Rental Income Tax",
      "1. Collect rental contracts for the target tax year and call `calc_rental_tax` and `get_tax_calendar`.",
      "2. Keep VAT and PIT lines separate and note that the profit method is not available for rental income.",
      "3. End with one clear next step.",
    ].join("\n"),
  },
  {
    name: "risk-explainer",
    title: "Risk Snapshot and Scorecard Explainer",
    useWhen: "Explaining a free 4-rule risk snapshot or a frozen 14-rule paid risk scorecard",
    directsTools: ["run_risk_snapshot", "get_deliverable_status"],
    body: [
      "# Risk Snapshot and Scorecard Explainer",
      "1. Call `run_risk_snapshot` for quick self-declared checks or `get_deliverable_status` (`expand: 'scorecard'`) for paid runs.",
      "2. Never upgrade or downgrade code-computed severities; never emit green wording for snapshots or incomplete evidence.",
      "3. State clearly what was not checked (accounts or cash outside uploaded files).",
      "4. End with one clear next step.",
    ].join("\n"),
  },
]);

const SKILL_MAP = new Map<string, CompiledSkill>(
  COMPILED_SKILLS.map((s) => [s.name, s]),
);

export function loadCompiledSkill(name: string): CompiledSkill | null {
  return SKILL_MAP.get(name.trim().toLowerCase()) ?? null;
}

export function renderCompiledSkillIndexPrefix(): string {
  const lines = [
    "Available compiled procedures (call `load_skill` when needed):",
    ...COMPILED_SKILLS.map(
      (s) =>
        `- ${s.name}: ${s.useWhen} (tools: ${s.directsTools.length > 0 ? s.directsTools.join(", ") : "none"})`,
    ),
  ];
  return lines.join("\n");
}
