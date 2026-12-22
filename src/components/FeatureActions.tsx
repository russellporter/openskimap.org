import AcUnitIcon from "@mui/icons-material/AcUnit";
import { Button } from "@mui/material";
import { centroid } from "@turf/centroid";
import * as React from "react";
import { regionAt } from "../weather/data";
import type EventBus from "./EventBus";
import type { MapFeature } from "./SelectedObject";

function parseAllowedWebsiteUrl(website: string): string | null {
  const trimmed = website.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

export function getWebsiteActions(websites: string[]): React.JSX.Element[] {
  const validWebsites = websites
    .map(parseAllowedWebsiteUrl)
    .filter((website): website is string => website !== null);

  if (validWebsites.length === 0) {
    return [];
  }

  return validWebsites.slice(0, 2).map((website, index) => (
    <Button
      key={`website-${index}`}
      size="small"
      color="primary"
      target="_blank"
      rel="noopener noreferrer"
      href={website}
    >
      Website {index > 0 ? "(alternate)" : ""}
    </Button>
  ));
}

export function getConditionsAction(
  feature: MapFeature,
  eventBus: EventBus,
): React.JSX.Element | null {
  const [lng, lat] = centroid(feature).geometry.coordinates;
  if (!regionAt(lng, lat)) {
    return null;
  }

  return (
    <Button
      key="conditions"
      size="small"
      color="primary"
      startIcon={<AcUnitIcon />}
      sx={{
        "& .MuiButton-startIcon": {
          marginRight: 0.75,
          alignItems: "center",
          transform: "translateY(-1px)",
          "& > *:nth-of-type(1)": {
            fontSize: 16,
          },
        },
      }}
      onClick={() => {
        eventBus.requestSnowcast([lng, lat]);
      }}
    >
      Conditions here
    </Button>
  );
}
