// Applies the colour theme before first paint. "system" follows prefers-color-scheme.
(() => {
  const STORAGE_KEY = "studio.theme";
  const THEME_COLORS = { dark: "#131624", light: "#f3f5fa" };
  const media = matchMedia("(prefers-color-scheme: light)");
  const root = document.documentElement;

  const readPreference = () => {
    try {
      const value = localStorage.getItem(STORAGE_KEY);
      return value === "light" || value === "dark" ? value : "system";
    } catch {
      return "system";
    }
  };

  const apply = (preference) => {
    const theme = preference === "system" ? (media.matches ? "light" : "dark") : preference;
    root.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[theme]);
  };

  let preference = readPreference();
  apply(preference);
  media.addEventListener("change", () => {
    if (preference === "system") apply(preference);
  });

  document.addEventListener("DOMContentLoaded", () => {
    const picker = document.querySelector(".theme-picker");
    if (!picker) return;
    picker.querySelector(`input[value="${preference}"]`).checked = true;
    picker.addEventListener("change", (event) => {
      preference = event.target.value;
      try {
        if (preference === "system") localStorage.removeItem(STORAGE_KEY);
        else localStorage.setItem(STORAGE_KEY, preference);
      } catch {}
      apply(preference);
    });
  });
})();
