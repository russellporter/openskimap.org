import { Chip, styled, useTheme } from "@mui/material";
import * as React from "react";

const StyledChip = styled(Chip)(({ theme }) => ({
  "& .MuiChip-label": {
    paddingLeft: theme.spacing(1),
    paddingRight: theme.spacing(1),
    fontSize: "1.25rem",
  },
  minWidth: "32px",
  flexShrink: 0,
}));

export const Badge: React.FunctionComponent<{
  text: string;
  color: string;
}> = (props) => {
  const theme = useTheme();
  // The badge fill is a data colour, so in dark mode its text follows the fill.
  const textColor =
    theme.palette.mode === "light"
      ? "var(--osm-surface)"
      : theme.palette.getContrastText(props.color);
  return (
    <StyledChip
      label={props.text}
      style={{
        backgroundColor: props.color,
        color: textColor,
      }}
    />
  );
};
