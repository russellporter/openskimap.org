import { StyledEngineProvider, ThemeProvider } from "@mui/material";
import * as React from "react";
import { useAppearance } from "./Appearance";
import { themes } from "./Theme";

export const Themed: React.FunctionComponent<React.PropsWithChildren<{}>> = (
  props,
) => {
  const { mode } = useAppearance();
  return (
    <StyledEngineProvider injectFirst>
      <ThemeProvider theme={themes[mode]}>{props.children}</ThemeProvider>
    </StyledEngineProvider>
  );
};
