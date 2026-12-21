import { Icon } from "../Icon";

/** Inline field validation message (risk tone, announced on change). */
export function FieldError({ id, message }: { id: string; message?: string | null }) {
  if (!message) return null;
  return (
    <p
      id={id}
      className="mt-1 flex items-start gap-1.5"
      style={{ color: "var(--rT)", fontSize: 13, lineHeight: "19px" }}
      role="alert"
    >
      <Icon name="warning-circle" size="sm" />
      <span>{message}</span>
    </p>
  );
}
