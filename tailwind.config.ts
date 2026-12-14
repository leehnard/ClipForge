import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: "class",
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "-apple-system", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "SFMono-Regular", "monospace"],
      },
      colors: {
        surface: {
          DEFAULT: "rgb(var(--cf-surface) / <alpha-value>)",
          muted: "rgb(var(--cf-surface-muted) / <alpha-value>)",
          elevated: "rgb(var(--cf-surface-elevated) / <alpha-value>)",
        },
        ink: {
          DEFAULT: "rgb(var(--cf-ink) / <alpha-value>)",
          muted: "rgb(var(--cf-ink-muted) / <alpha-value>)",
        },
        accent: {
          DEFAULT: "rgb(var(--cf-accent) / <alpha-value>)",
          foreground: "rgb(var(--cf-accent-fg) / <alpha-value>)",
        },
      },
    },
  },
  plugins: [],
};

export default config;
