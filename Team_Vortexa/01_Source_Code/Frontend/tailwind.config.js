/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Manrope"', "-apple-system", "BlinkMacSystemFont", '"Segoe UI"', "sans-serif"],
        serif: ['"Instrument Serif"', "Georgia", "serif"],
        mono: ['"Geist Mono"', "ui-monospace", "SFMono-Regular", "monospace"],
      },
      colors: {
        ink: "#0d2429",
        "ink-soft": "#17383e",
        paper: "#f7f6f1",
        sage: "#edf0e9",
        lime: "#d8f27b",
        "lime-deep": "#b9d95e",
        teal: "#28645b",
        muted: "#647478",
        line: "#dfe3dc",
        peach: "#f2b59b",
        lavender: "#ddd9f4",
      },
    },
  },
  plugins: [],
};
