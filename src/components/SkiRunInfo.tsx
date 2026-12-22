import AcUnitIcon from "@mui/icons-material/AcUnit";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import HighlightIcon from "@mui/icons-material/Highlight";
import LocalHospitalIcon from "@mui/icons-material/LocalHospital";
import WarningIcon from "@mui/icons-material/Warning";
import { Avatar, CardActions, Chip, Typography } from "@mui/material";
import { LineString } from "geojson";
import * as maplibregl from "maplibre-gl";
import {
  getRunColor,
  getRunElevationData,
  RunFeature,
  RunGrooming,
  RunProperties,
  RunUse,
} from "openskidata-format";
import * as React from "react";
import { Badge } from "./Badge";
import { CardHeader } from "./CardHeader";
import EventBus from "./EventBus";
import { getConditionsAction, getWebsiteActions } from "./FeatureActions";
import { ScrollableCard } from "./ScrollableCard";
import { SourceSummary } from "./SourceSummary";
import { formattedSlope } from "./utils/formattedSlope";
import { getRunTitleAndSubtitle } from "./utils/PageMetadata";
import * as UnitHelpers from "./utils/UnitHelpers";

const HeightProfile = React.lazy(() =>
  import("./HeightProfile").then((module) => ({
    default: module.HeightProfile,
  })),
);

interface Props {
  feature: RunFeature;
  eventBus: EventBus;
  unitSystem: UnitHelpers.UnitSystem;
  width?: number;
  map: maplibregl.Map;
}

export const SkiRunInfo: React.FunctionComponent<Props> = (props) => {
  const feature = props.feature;
  const properties = feature.properties;

  const elevationData = React.useMemo(() => {
    return getRunElevationData(feature);
  }, [feature]);
  const { title, subtitle } = getRunTitleAndSubtitle(props.feature.properties);
  const conditionsAction = getConditionsAction(props.feature, props.eventBus);
  const actions = [
    ...(conditionsAction ? [conditionsAction] : []),
    ...getWebsiteActions(properties.websites),
  ];
  return (
    <ScrollableCard
      width={props.width}
      header={
        <CardHeader
          onClose={props.eventBus.hideInfo}
          breadcrumbs={{
            eventBus: props.eventBus,
            feature: props.feature,
          }}
        />
      }
      footer={
        actions.length > 0 ? (
          <CardActions sx={{ flexWrap: "wrap" }}>{actions}</CardActions>
        ) : undefined
      }
    >
      <Typography gutterBottom variant="h5" component="h2">
        {properties.ref && (
          <span style={{ display: "inline-block", marginRight: "8px" }}>
            <Badge
              text={properties.ref}
              color={getRunColor(
                properties.difficultyConvention,
                properties.difficulty,
              )}
            />
          </span>
        )}
        <span style={{ verticalAlign: "middle" }}>{title}</span>
      </Typography>
      {subtitle && <Typography>{subtitle}</Typography>}
      <GroomingLabel feature={feature} />
      {properties.snowmaking === true ? (
        <Chip icon={<AcUnitIcon />} label="Snowmaking" sx={{ mr: 1 }} />
      ) : null}
      {properties.snowfarming === true ? (
        <Chip icon={<AcUnitIcon />} label="Snowfarming" sx={{ mr: 1 }} />
      ) : null}
      {properties.oneway === true &&
      !properties.uses.includes(RunUse.Downhill) ? (
        <Chip
          avatar={
            <Avatar>
              <ArrowForwardIcon />
            </Avatar>
          }
          label="One Way"
          sx={{ mr: 1 }}
        />
      ) : null}
      {properties.lit === true ? (
        <Chip
          avatar={
            <Avatar>
              <HighlightIcon />
            </Avatar>
          }
          label="Night Lit"
          sx={{ mr: 1 }}
        />
      ) : null}
      {properties.tunnel === true ? (
        <Chip label="Tunnel" sx={{ mr: 1 }} />
      ) : null}
      {properties.gladed === true ? (
        <Chip label="Gladed" sx={{ mr: 1 }} />
      ) : null}
      {properties.patrolled === true ? (
        <Chip
          avatar={
            <Avatar>
              <LocalHospitalIcon />
            </Avatar>
          }
          label="Patrolled"
          sx={{ mr: 1 }}
        />
      ) : null}
      {properties.patrolled === false ? (
        <Chip
          avatar={
            <Avatar>
              <WarningIcon />
            </Avatar>
          }
          label="Not Patrolled"
          sx={{ mr: 1 }}
        />
      ) : null}
      <Typography className={"distance-and-elevation-info"}>
        {elevationData && elevationData.inclinedLengthInMeters ? (
          <span>
            Distance:{" "}
            {UnitHelpers.distanceText({
              distanceInMeters: elevationData.inclinedLengthInMeters,
              unitSystem: props.unitSystem,
            })}
          </span>
        ) : null}
        {elevationData && elevationData.ascentInMeters > 1 ? (
          <span>
            Ascent:{" "}
            {UnitHelpers.heightText(
              elevationData.ascentInMeters,
              props.unitSystem,
            )}
          </span>
        ) : null}
        {elevationData && elevationData.descentInMeters > 1 ? (
          <span>
            Descent:{" "}
            {UnitHelpers.heightText(
              elevationData.descentInMeters,
              props.unitSystem,
            )}
          </span>
        ) : null}
      </Typography>
      {elevationData &&
        (elevationData.averagePitchInPercent !== null ||
          elevationData.maxPitchInPercent !== null) && (
          <Typography className={"distance-and-elevation-info"}>
            {elevationData.averagePitchInPercent !== null && (
              <span>
                Average Slope:{" "}
                {formattedSlope(elevationData.averagePitchInPercent)}
              </span>
            )}
            {elevationData.maxPitchInPercent !== null && (
              <span>
                Max Slope: {formattedSlope(elevationData.maxPitchInPercent)}
              </span>
            )}
          </Typography>
        )}
      {properties.description && (
        <Typography>
          <span>Notes: {properties.description}</span>
        </Typography>
      )}
      {elevationData !== null && (
        <React.Suspense fallback={null}>
          <HeightProfile
            key={properties.id}
            feature={feature as GeoJSON.Feature<LineString, RunProperties>}
            elevationData={elevationData}
            map={props.map}
            unitSystem={props.unitSystem}
          />
        </React.Suspense>
      )}
      {<SourceSummary sources={properties.sources} />}
    </ScrollableCard>
  );
};

const GroomingLabel: React.FunctionComponent<{ feature: RunFeature }> = (
  props,
) => {
  const grooming = props.feature.properties.grooming;
  const isNordic = props.feature.properties.uses.includes(RunUse.Nordic);

  let text;
  switch (grooming) {
    case RunGrooming.Classic:
      text = isNordic ? "Classic" : "Groomed";
      break;
    case RunGrooming.Skating:
      text = "Skate";
      break;
    case RunGrooming.ClassicAndSkating:
      text = "Classic & Skate";
      break;
    case RunGrooming.Mogul:
      text = "Moguls";
      break;
    case RunGrooming.Scooter:
      text = isNordic ? "Classic (narrow)" : "Groomed (narrow)";
      break;
    case RunGrooming.Backcountry:
      text = "Ungroomed";
      break;
    default:
      return null;
  }

  return <Chip label={text} sx={{ mr: 1 }} />;
};
