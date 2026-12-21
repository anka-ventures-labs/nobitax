/**
 * Locked VI/EN authentication copy for public web launch (Lane L1 -> L4).
 *
 * Kept separate from `docs/design/nobi-copy-pack.md` and `src/lib/copy/nobi-copy.ts`
 * so the legal copy-pack SHA-256 hash (`npm run check:copy-hash`) remains intact.
 * Lane L4 UI components should consume these strings verbatim rather than authoring
 * ad-hoc auth wording.
 */
import type { CopyLocale } from "@/lib/copy/nobi-copy";

export type AuthErrorKey =
  | "invalid_credentials"
  | "email_already_exists"
  | "password_too_short"
  | "password_too_long"
  | "rate_limited"
  | "google_cancelled"
  | "google_failed"
  | "expired_token"
  | "invalid_token"
  | "email_not_verified"
  | "account_erased"
  | "network_error"
  | "unknown";

export interface AuthCopyPack {
  login: {
    title: string;
    subtitle: string;
    signUpTitle: string;
    signUpSubtitle: string;
    trustNote: string;
    googleCta: string;
    googleLoading: string;
    divider: string;
    tabs: {
      signIn: string;
      signUp: string;
    };
    fields: {
      emailLabel: string;
      emailPlaceholder: string;
      passwordLabel: string;
      passwordPlaceholder: string;
      passwordHint: string;
      confirmPasswordLabel: string;
      confirmPasswordPlaceholder: string;
      displayNameLabel: string;
      displayNamePlaceholder: string;
    };
    validation: {
      emailRequired: string;
      emailInvalid: string;
      passwordRequired: string;
      passwordTooShort: string;
      passwordTooLong: string;
      confirmPasswordMismatch: string;
      displayNameRequired: string;
      displayNameTooLong: string;
    };
    actions: {
      signInSubmit: string;
      signInLoading: string;
      signUpSubmit: string;
      signUpLoading: string;
      forgotPasswordLink: string;
      switchToSignUpPrompt: string;
      switchToSignUpAction: string;
      switchToSignInPrompt: string;
      switchToSignInAction: string;
      showPassword: string;
      hidePassword: string;
    };
    devFallback: {
      toggleLabel: string;
      helper: string;
      submitCta: string;
    };
  };
  forgotPassword: {
    title: string;
    subtitle: string;
    emailLabel: string;
    emailPlaceholder: string;
    submitCta: string;
    submitting: string;
    successTitle: string;
    successBody: string;
    backToLogin: string;
  };
  resetPassword: {
    title: string;
    subtitle: string;
    newPasswordLabel: string;
    newPasswordPlaceholder: string;
    confirmPasswordLabel: string;
    confirmPasswordPlaceholder: string;
    passwordHint: string;
    submitCta: string;
    submitting: string;
    successTitle: string;
    successBody: string;
    goToLoginCta: string;
    expiredTitle: string;
    expiredBody: string;
    requestNewLinkCta: string;
  };
  verifyEmail: {
    verifyingTitle: string;
    verifyingBody: string;
    successTitle: string;
    successBody: string;
    continueCta: string;
    expiredTitle: string;
    expiredBody: string;
    resendCta: string;
    resending: string;
    resentNotice: string;
    backToLogin: string;
  };
  unverifiedBanner: {
    title: string;
    body: string;
    resendCta: string;
    resending: string;
    resentSuccess: string;
    dismiss: string;
  };
  profileSecurity: {
    sectionTitle: string;
    sectionSubtitle: string;
    emailRowLabel: string;
    verifiedBadge: string;
    unverifiedBadge: string;
    resendVerificationCta: string;
    verificationSent: string;
    googleRowLabel: string;
    googleLinkedBadge: string;
    googleNotLinkedHint: string;
    googleLinkCta: string;
    googleLinking: string;
    passwordRowLabel: string;
    changePasswordTitle: string;
    setPasswordTitle: string;
    currentPasswordLabel: string;
    newPasswordLabel: string;
    confirmPasswordLabel: string;
    changePasswordCta: string;
    changingPassword: string;
    passwordUpdated: string;
    signOutCta: string;
    signingOut: string;
  };
  errors: Record<AuthErrorKey, string>;
}

export const AUTH_COPY_VI: AuthCopyPack = {
  login: {
    title: "Đăng nhập Nobitax",
    subtitle:
      "Lưu giữ hồ sơ chủ thể thuế, chứng từ và lịch sử trò chuyện cùng Nobi trong không gian riêng của bạn.",
    signUpTitle: "Tạo tài khoản Nobitax",
    signUpSubtitle:
      "Bắt đầu hỏi luật thuế 2026 và kiểm tra rủi ro hồ sơ của bạn trong vài phút.",
    trustNote:
      "Hồ sơ thuế và chứng từ của bạn được tách riêng theo tài khoản — bạn có thể xuất hoặc xóa toàn bộ dữ liệu bất cứ lúc nào.",
    googleCta: "Tiếp tục với Google",
    googleLoading: "Đang chuyển sang Google...",
    divider: "hoặc dùng email",
    tabs: {
      signIn: "Đăng nhập",
      signUp: "Tạo tài khoản",
    },
    fields: {
      emailLabel: "Email",
      emailPlaceholder: "ban@email.com",
      passwordLabel: "Mật khẩu",
      passwordPlaceholder: "Nhập mật khẩu của bạn",
      passwordHint: "Tối thiểu 8 ký tự.",
      confirmPasswordLabel: "Nhập lại mật khẩu",
      confirmPasswordPlaceholder: "Nhập lại mật khẩu để xác nhận",
      displayNameLabel: "Tên hiển thị",
      displayNamePlaceholder: "Ví dụ: Minh Anh",
    },
    validation: {
      emailRequired: "Bạn vui lòng nhập địa chỉ email.",
      emailInvalid: "Địa chỉ email chưa đúng định dạng.",
      passwordRequired: "Bạn vui lòng nhập mật khẩu.",
      passwordTooShort: "Mật khẩu cần ít nhất 8 ký tự.",
      passwordTooLong: "Mật khẩu tối đa 128 ký tự.",
      confirmPasswordMismatch: "Mật khẩu nhập lại chưa khớp.",
      displayNameRequired: "Bạn vui lòng nhập tên hiển thị.",
      displayNameTooLong: "Tên hiển thị tối đa 120 ký tự.",
    },
    actions: {
      signInSubmit: "Đăng nhập",
      signInLoading: "Đang đăng nhập...",
      signUpSubmit: "Tạo tài khoản",
      signUpLoading: "Đang tạo tài khoản...",
      forgotPasswordLink: "Quên mật khẩu?",
      switchToSignUpPrompt: "Chưa có tài khoản Nobitax?",
      switchToSignUpAction: "Tạo tài khoản",
      switchToSignInPrompt: "Đã có tài khoản?",
      switchToSignInAction: "Đăng nhập",
      showPassword: "Hiện mật khẩu",
      hidePassword: "Ẩn mật khẩu",
    },
    devFallback: {
      toggleLabel: "Đăng nhập nhanh (môi trường thử nghiệm)",
      helper:
        "Chỉ bật trong môi trường phát triển nội bộ cho email thử nghiệm.",
      submitCta: "Đăng nhập thử nghiệm",
    },
  },
  forgotPassword: {
    title: "Quên mật khẩu",
    subtitle:
      "Nhập email bạn đã đăng ký Nobitax. Chúng tôi sẽ gửi đường dẫn đặt lại mật khẩu nếu tài khoản tồn tại.",
    emailLabel: "Email tài khoản",
    emailPlaceholder: "ban@email.com",
    submitCta: "Gửi đường dẫn đặt lại mật khẩu",
    submitting: "Đang gửi email...",
    successTitle: "Đã tiếp nhận yêu cầu",
    successBody:
      "Nếu email này đã đăng ký trên Nobitax, đường dẫn đặt lại mật khẩu đã được gửi tới hộp thư của bạn (nhớ kiểm tra cả mục Quảng cáo / Spam).",
    backToLogin: "Quay lại đăng nhập",
  },
  resetPassword: {
    title: "Đặt lại mật khẩu mới",
    subtitle:
      "Chọn mật khẩu mới tối thiểu 8 ký tự để tiếp tục truy cập tài khoản Nobitax của bạn.",
    newPasswordLabel: "Mật khẩu mới",
    newPasswordPlaceholder: "Ít nhất 8 ký tự",
    confirmPasswordLabel: "Xác nhận mật khẩu mới",
    confirmPasswordPlaceholder: "Nhập lại mật khẩu mới",
    passwordHint: "Tối thiểu 8 ký tự, nên kết hợp chữ và số.",
    submitCta: "Cập nhật mật khẩu",
    submitting: "Đang cập nhật mật khẩu...",
    successTitle: "Đã đặt lại mật khẩu thành công",
    successBody:
      "Mật khẩu mới của bạn đã có hiệu lực. Bạn có thể đăng nhập lại ngay bây giờ.",
    goToLoginCta: "Đăng nhập ngay",
    expiredTitle: "Đường dẫn đặt lại mật khẩu đã hết hạn",
    expiredBody:
      "Đường dẫn này không hợp lệ hoặc đã được sử dụng. Bạn vui lòng yêu cầu gửi lại một đường dẫn mới.",
    requestNewLinkCta: "Gửi lại đường dẫn đặt lại mật khẩu",
  },
  verifyEmail: {
    verifyingTitle: "Đang xác nhận email của bạn...",
    verifyingBody: "Vui lòng đợi trong giây lát.",
    successTitle: "Email đã được xác nhận",
    successBody:
      "Tài khoản Nobitax của bạn đã được xác minh đầy đủ. Bạn có thể tiếp tục làm việc cùng Nobi ngay.",
    continueCta: "Tiếp tục với Nobi",
    expiredTitle: "Đường dẫn xác nhận không còn hiệu lực",
    expiredBody:
      "Đường dẫn xác nhận email đã hết hạn hoặc không hợp lệ. Bạn có thể yêu cầu gửi lại email xác nhận mới.",
    resendCta: "Gửi lại email xác nhận",
    resending: "Đang gửi lại...",
    resentNotice: "Đã gửi lại email xác nhận. Bạn kiểm tra hộp thư nhé.",
    backToLogin: "Về trang đăng nhập",
  },
  unverifiedBanner: {
    title: "Email của bạn chưa được xác nhận",
    body: "Xác nhận địa chỉ email giúp bạn khôi phục tài khoản và nhận thông báo hồ sơ thuế an toàn hơn.",
    resendCta: "Gửi lại email xác nhận",
    resending: "Đang gửi...",
    resentSuccess: "Đã gửi email xác nhận — bạn kiểm tra hộp thư nhé.",
    dismiss: "Để sau",
  },
  profileSecurity: {
    sectionTitle: "Đăng nhập & Bảo mật",
    sectionSubtitle:
      "Quản lý email xác minh, tài khoản Google liên kết và mật khẩu đăng nhập Nobitax.",
    emailRowLabel: "Địa chỉ email",
    verifiedBadge: "Đã xác nhận",
    unverifiedBadge: "Chưa xác nhận",
    resendVerificationCta: "Gửi lại email xác nhận",
    verificationSent: "Đã gửi email xác nhận tới hộp thư của bạn.",
    googleRowLabel: "Tài khoản Google",
    googleLinkedBadge: "Đã liên kết Google",
    googleNotLinkedHint: "Liên kết để đăng nhập một chạm an toàn bằng Google.",
    googleLinkCta: "Liên kết tài khoản Google",
    googleLinking: "Đang chuyển sang Google...",
    passwordRowLabel: "Mật khẩu",
    changePasswordTitle: "Đổi mật khẩu",
    setPasswordTitle: "Đặt mật khẩu đăng nhập bằng email",
    currentPasswordLabel: "Mật khẩu hiện tại",
    newPasswordLabel: "Mật khẩu mới",
    confirmPasswordLabel: "Xác nhận mật khẩu mới",
    changePasswordCta: "Lưu mật khẩu mới",
    changingPassword: "Đang lưu mật khẩu...",
    passwordUpdated: "Mật khẩu của bạn đã được cập nhật.",
    signOutCta: "Đăng xuất khỏi thiết bị này",
    signingOut: "Đang đăng xuất...",
  },
  errors: {
    invalid_credentials:
      "Email hoặc mật khẩu chưa đúng. Bạn kiểm tra lại hoặc dùng Quên mật khẩu nhé.",
    email_already_exists:
      "Email này đã có tài khoản Nobitax. Bạn hãy chuyển sang tab Đăng nhập hoặc tiếp tục với Google nhé.",
    password_too_short: "Mật khẩu cần ít nhất 8 ký tự.",
    password_too_long: "Mật khẩu vượt quá giới hạn 128 ký tự.",
    rate_limited:
      "Bạn thao tác hơi nhanh. Vui lòng đợi khoảng 1 phút rồi thử lại nhé.",
    google_cancelled:
      "Bạn đã hủy đăng nhập Google. Bạn có thể bấm thử lại bất cứ lúc nào.",
    google_failed:
      "Không thể hoàn tất đăng nhập bằng Google lúc này. Bạn thử lại hoặc dùng email nhé.",
    expired_token:
      "Đường dẫn đã hết hạn hoặc đã được sử dụng. Bạn vui lòng yêu cầu gửi lại đường dẫn mới.",
    invalid_token:
      "Đường dẫn xác thực không hợp lệ. Bạn vui lòng yêu cầu gửi lại email mới.",
    email_not_verified:
      "Email của bạn chưa được xác nhận. Bạn kiểm tra hộp thư hoặc bấm gửi lại email xác nhận nhé.",
    account_erased:
      "Tài khoản này đã được xóa theo yêu cầu quyền riêng tư và không thể đăng nhập lại.",
    network_error:
      "Không kết nối được tới máy chủ Nobitax. Bạn kiểm tra mạng và thử lại nhé.",
    unknown:
      "Có lỗi xảy ra khi xác thực. Bạn vui lòng thử lại sau ít phút.",
  },
};

export const AUTH_COPY_EN: AuthCopyPack = {
  login: {
    title: "Sign in to Nobitax",
    subtitle:
      "Keep your tax entity profiles, documents, and Nobi chat history safely separated in your private workspace.",
    signUpTitle: "Create your Nobitax account",
    signUpSubtitle:
      "Start checking 2026 Vietnam tax rules and compliance risks in minutes.",
    trustNote:
      "Your tax profiles and documents stay isolated to your account — you can export or erase all data anytime.",
    googleCta: "Continue with Google",
    googleLoading: "Redirecting to Google...",
    divider: "or use email",
    tabs: {
      signIn: "Sign in",
      signUp: "Create account",
    },
    fields: {
      emailLabel: "Email",
      emailPlaceholder: "you@email.com",
      passwordLabel: "Password",
      passwordPlaceholder: "Enter your password",
      passwordHint: "At least 8 characters.",
      confirmPasswordLabel: "Confirm password",
      confirmPasswordPlaceholder: "Re-enter your password",
      displayNameLabel: "Display name",
      displayNamePlaceholder: "e.g. Minh Anh",
    },
    validation: {
      emailRequired: "Please enter your email address.",
      emailInvalid: "Please enter a valid email address.",
      passwordRequired: "Please enter your password.",
      passwordTooShort: "Password must be at least 8 characters.",
      passwordTooLong: "Password must be at most 128 characters.",
      confirmPasswordMismatch: "Passwords do not match.",
      displayNameRequired: "Please enter your display name.",
      displayNameTooLong: "Display name must be at most 120 characters.",
    },
    actions: {
      signInSubmit: "Sign in",
      signInLoading: "Signing in...",
      signUpSubmit: "Create account",
      signUpLoading: "Creating account...",
      forgotPasswordLink: "Forgot password?",
      switchToSignUpPrompt: "New to Nobitax?",
      switchToSignUpAction: "Create account",
      switchToSignInPrompt: "Already have an account?",
      switchToSignInAction: "Sign in",
      showPassword: "Show password",
      hidePassword: "Hide password",
    },
    devFallback: {
      toggleLabel: "Quick sign-in (local dev only)",
      helper: "Enabled only in local development for synthetic test emails.",
      submitCta: "Dev sign in",
    },
  },
  forgotPassword: {
    title: "Forgot password",
    subtitle:
      "Enter the email registered with Nobitax. If an account exists, we will send you a password reset link.",
    emailLabel: "Account email",
    emailPlaceholder: "you@email.com",
    submitCta: "Send password reset link",
    submitting: "Sending email...",
    successTitle: "Request received",
    successBody:
      "If this email is registered on Nobitax, a password reset link is on its way (please also check Spam / Promotions).",
    backToLogin: "Back to sign in",
  },
  resetPassword: {
    title: "Choose a new password",
    subtitle:
      "Pick a new password of at least 8 characters to regain access to your Nobitax account.",
    newPasswordLabel: "New password",
    newPasswordPlaceholder: "At least 8 characters",
    confirmPasswordLabel: "Confirm new password",
    confirmPasswordPlaceholder: "Re-enter your new password",
    passwordHint: "At least 8 characters; mix letters and numbers.",
    submitCta: "Update password",
    submitting: "Updating password...",
    successTitle: "Password updated",
    successBody: "Your new password is active. You can sign in right away.",
    goToLoginCta: "Sign in now",
    expiredTitle: "Reset link expired",
    expiredBody:
      "This password reset link is invalid or has already been used. Please request a fresh link.",
    requestNewLinkCta: "Request a new reset link",
  },
  verifyEmail: {
    verifyingTitle: "Verifying your email...",
    verifyingBody: "Please wait a moment.",
    successTitle: "Email verified",
    successBody:
      "Your Nobitax account email is confirmed. You can continue working with Nobi.",
    continueCta: "Continue to Nobi",
    expiredTitle: "Verification link is no longer valid",
    expiredBody:
      "This verification link has expired or is invalid. You can request a new verification email.",
    resendCta: "Resend verification email",
    resending: "Resending...",
    resentNotice: "A new verification email has been sent. Please check your inbox.",
    backToLogin: "Back to sign in",
  },
  unverifiedBanner: {
    title: "Your email is not verified yet",
    body: "Verifying your email keeps account recovery and tax document notifications secure.",
    resendCta: "Resend verification email",
    resending: "Sending...",
    resentSuccess: "Verification email sent — please check your inbox.",
    dismiss: "Later",
  },
  profileSecurity: {
    sectionTitle: "Sign-in & Security",
    sectionSubtitle:
      "Manage your verified email, linked Google account, and Nobitax password.",
    emailRowLabel: "Email address",
    verifiedBadge: "Verified",
    unverifiedBadge: "Unverified",
    resendVerificationCta: "Resend verification email",
    verificationSent: "Verification email sent to your inbox.",
    googleRowLabel: "Google account",
    googleLinkedBadge: "Google linked",
    googleNotLinkedHint: "Link Google for quick, secure one-tap sign-in.",
    googleLinkCta: "Link Google account",
    googleLinking: "Redirecting to Google...",
    passwordRowLabel: "Password",
    changePasswordTitle: "Change password",
    setPasswordTitle: "Set an email password",
    currentPasswordLabel: "Current password",
    newPasswordLabel: "New password",
    confirmPasswordLabel: "Confirm new password",
    changePasswordCta: "Save new password",
    changingPassword: "Saving password...",
    passwordUpdated: "Your password has been updated.",
    signOutCta: "Sign out of this device",
    signingOut: "Signing out...",
  },
  errors: {
    invalid_credentials:
      "Incorrect email or password. Please check and try again, or use Forgot password.",
    email_already_exists:
      "An account with this email already exists. Switch to Sign in or continue with Google.",
    password_too_short: "Password must be at least 8 characters.",
    password_too_long: "Password cannot exceed 128 characters.",
    rate_limited:
      "Too many attempts in a short time. Please wait about a minute and try again.",
    google_cancelled:
      "Google sign-in was cancelled. You can try again whenever you are ready.",
    google_failed:
      "Unable to complete Google sign-in right now. Please try again or sign in with email.",
    expired_token:
      "This link has expired or has already been used. Please request a new one.",
    invalid_token:
      "This verification link is invalid. Please request a fresh email.",
    email_not_verified:
      "Your email is not verified yet. Please check your inbox or resend the verification email.",
    account_erased:
      "This account was permanently erased under a privacy request and cannot sign in again.",
    network_error:
      "Could not reach Nobitax servers. Please check your connection and try again.",
    unknown: "Something went wrong during authentication. Please try again.",
  },
};

export const AUTH_COPY: Record<CopyLocale, AuthCopyPack> = {
  vi: AUTH_COPY_VI,
  en: AUTH_COPY_EN,
};

export function getAuthCopy(locale: CopyLocale = "vi"): AuthCopyPack {
  return AUTH_COPY[locale] ?? AUTH_COPY_VI;
}

/**
 * Map Better Auth error codes / OAuth callback error params / HTTP statuses
 * onto safe, locked user-facing copy.
 */
export function resolveAuthErrorMessage(
  codeOrMessage: string | null | undefined,
  locale: CopyLocale = "vi",
): string {
  const errors = getAuthCopy(locale).errors;
  if (!codeOrMessage) return errors.unknown;

  const normalized = codeOrMessage.trim().toLowerCase();

  if (
    normalized === "invalid_credentials" ||
    normalized === "invalid_email_or_password" ||
    normalized === "invalid_password" ||
    normalized === "user_not_found" ||
    normalized.includes("invalid email or password")
  ) {
    return errors.invalid_credentials;
  }
  if (
    normalized === "email_already_exists" ||
    normalized === "user_already_exists" ||
    normalized === "user_already_exists_use_another_email" ||
    normalized.includes("already exists")
  ) {
    return errors.email_already_exists;
  }
  if (
    normalized === "password_too_short" ||
    normalized.includes("too short")
  ) {
    return errors.password_too_short;
  }
  if (
    normalized === "password_too_long" ||
    normalized.includes("too long")
  ) {
    return errors.password_too_long;
  }
  if (
    normalized === "rate_limited" ||
    normalized === "too_many_requests" ||
    normalized.includes("rate limit") ||
    normalized.includes("too many requests")
  ) {
    return errors.rate_limited;
  }
  if (
    normalized === "google_cancelled" ||
    normalized === "access_denied" ||
    normalized === "oauth_cancelled"
  ) {
    return errors.google_cancelled;
  }
  if (
    normalized === "google_failed" ||
    normalized.startsWith("oauth_") ||
    normalized === "state_mismatch" ||
    normalized === "unable_to_create_user"
  ) {
    return errors.google_failed;
  }
  if (
    normalized === "expired_token" ||
    normalized === "token_expired" ||
    normalized.includes("expired")
  ) {
    return errors.expired_token;
  }
  if (
    normalized === "invalid_token" ||
    normalized.includes("invalid token")
  ) {
    return errors.invalid_token;
  }
  if (
    normalized === "email_not_verified" ||
    normalized.includes("not verified")
  ) {
    return errors.email_not_verified;
  }
  if (normalized === "account_erased") {
    return errors.account_erased;
  }
  if (
    normalized === "network_error" ||
    normalized.includes("failed to fetch") ||
    normalized.includes("network")
  ) {
    return errors.network_error;
  }

  return errors.unknown;
}
