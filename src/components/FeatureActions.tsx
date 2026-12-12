import { centroid } from "@turf/centroid";
import AcUnitIcon from "@mui/icons-material/AcUnit";
import type EventBus from "./EventBus";
import type { MapFeature } from "./SelectedObject";
import { Button } from "@mui/material";
import * as React from "react";

export function getWebsiteActions(websites: string[]): React.JSX.Element[] {
  if (websites.length === 0) {
    return [];
  }

  return websites.slice(0, 2).map((website, index) => (
    <Button
      key={`website-${index}`}
      size="small"
      color="primary"
      target="_blank"
      href={website}
    >
      Website {index > 0 ? "(alternate)" : ""}
    </Button>
  ));
}

export function ConditionsAction({
  feature,
  eventBus,
}: {
  feature: MapFeature;
  eventBus: EventBus;
}) {
  return (
    <Button
      size="small"
      startIcon={<AcUnitIcon />}
      onClick={() => {
        const [lng, lat] = centroid(feature).geometry.coordinates;
        eventBus.requestSnowcast([lng, lat]);
      }}
    >
      Conditions here
    </Button>
  );
}
