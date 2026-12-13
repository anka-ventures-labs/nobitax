import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        paper: "var(--nobitax-paper)",
        card: "var(--nobitax-card)",
        cream: "var(--nobitax-cream)",
        hairline: "var(--nobitax-hairline)",
        ink: "var(--nobitax-ink)",
        "ink-2": "var(--nobitax-ink-2)",
        "ink-3": "var(--nobitax-ink-3)",
        navy: "var(--nobitax-navy)",
        "navy-deep": "var(--nobitax-navy-deep)",
        "navy-hi": "var(--nobitax-navy-hi)",
        sun: "var(--nobitax-sun)",
        "sun-soft": "var(--nobitax-sun-soft)",
        "sun-deep": "var(--nobitax-sun-deep)",
        "sun-dark": "var(--nobitax-sun-dark)",
        "ok-text": "var(--nobitax-ok-text)",
        "ok-tint": "var(--nobitax-ok-tint)",
        "ok-solid": "var(--nobitax-ok-solid)",
        "warn-text": "var(--nobitax-warn-text)",
        "warn-tint": "var(--nobitax-warn-tint)",
        "warn-solid": "var(--nobitax-warn-solid)",
        "warn-icon": "var(--nobitax-warn-icon)",
        "risk-text": "var(--nobitax-risk-text)",
        "risk-tint": "var(--nobitax-risk-tint)",
        "risk-solid": "var(--nobitax-risk-solid)",
      },
      fontFamily: {
        sans: ["var(--font-be-vietnam-pro)", "system-ui", "sans-serif"],
        serif: ["var(--font-literata)", "Georgia", "serif"],
      },
    },
  },
  plugins: [],
};

export default config;
