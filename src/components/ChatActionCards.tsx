"use client";

import {
  ExpertActionConfirmCard,
  ExpertActionReceipt,
  type ActionConfirmationState,
  type ActionConfirmationSubmit,
} from "@anka-ventures/expert-react";
import { ApiError, decideChatAction, type ChatActionReceipt } from "./client/api";

const LABELS: Record<ActionConfirmationState, string> = {
  idle: "Chưa thực hiện. Bạn xác nhận hoặc hủy nhé.",
  submitting: "Đang gửi…",
  executed: "Đã thực hiện.",
  cancelled: "Đã hủy. Chưa có gì thay đổi.",
  expired: "Yêu cầu này không còn hiệu lực. Bạn yêu cầu lại nếu vẫn cần nhé.",
  refused: "Hiện không thể thực hiện thao tác này.",
  stale: "Thông tin đã thay đổi từ lúc đề xuất nên chưa có gì được thực hiện.",
  failed: "Thao tác không thành công. Chưa có gì thay đổi.",
  uncertain: "Chưa xác nhận được kết quả. Bạn tải lại trang để kiểm tra trước khi thử lại nhé.",
  offline: "Bạn đang mất mạng nên yêu cầu chưa được gửi. Bạn thử lại khi có mạng nhé.",
};

const submit: ActionConfirmationSubmit = async (confirmationId, decision) => {
  if (!navigator.onLine) return { status: "offline", summary: LABELS.offline };
  try {
    return await decideChatAction(confirmationId, decision);
  } catch (error) {
    // Turned away before the proposal was read, so nothing can have changed.
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      return {
        status: "refused",
        summary: "Phiên đăng nhập không còn hợp lệ nên chưa có gì được thực hiện. Bạn đăng nhập lại nhé.",
      };
    }
    throw error;
  }
};

/** What the server did or proposes in one reply. The text comes from the server, not the model. */
export function ChatActionCards({
  receipts,
  onNavigate,
}: {
  receipts: readonly ChatActionReceipt[];
  onNavigate: (path: string) => void;
}) {
  return (
    <div className="nx-actions">
      {receipts.map((receipt) =>
        receipt.confirmation ? (
          <ExpertActionConfirmCard
            key={receipt.confirmation.confirmationId}
            confirmation={receipt.confirmation}
            submit={submit}
            onNavigate={onNavigate}
            labels={LABELS}
          />
        ) : (
          <ExpertActionReceipt
            key={receipt.receiptId}
            status={receipt.status}
            summary={receipt.summary}
            link={receipt.link}
            onNavigate={onNavigate}
          />
        ),
      )}
    </div>
  );
}
