import { createTheme } from "@mui/material/styles";

export const themes = {
  light: createTheme({ palette: { mode: "light" } }),
  dark: createTheme({
    palette: {
      mode: "dark",
      background: { paper: "#152235", default: "#0f1928" },
      text: { primary: "#f2f6ff", secondary: "#b1c1d7" },
      divider: "#35455a",
      primary: { main: "#86b4ff" },
    },
    components: {
      MuiPaper: { styleOverrides: { root: { backgroundImage: "none" } } },
      MuiBackdrop: {
        styleOverrides: {
          root: {
            "&:not(.MuiBackdrop-invisible)": {
              backgroundColor: "var(--osm-scrim)",
            },
          },
        },
      },
    },
  }),
};
