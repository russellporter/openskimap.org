import {
  Box,
  FormControl,
  FormControlLabel,
  FormLabel,
  Radio,
  RadioGroup,
  Slider,
  Switch,
  Typography,
} from "@mui/material";
import * as React from "react";
import { setAppearance, useAppearance, type Appearance } from "./Appearance";
import EventBus from "./EventBus";
import { ModalHeader } from "./ModalHeader";
import { UnitSystem } from "./utils/UnitHelpers";

interface Props {
  unitSystem: UnitSystem;
  terrainInspectorEnabled: boolean;
  terrainExaggeration: number;
  eventBus: EventBus;
}

function exaggerationToSlider(exaggeration: number): number {
  return Math.log10(Math.max(0.1, exaggeration));
}

function sliderToExaggeration(sliderValue: number): number {
  return Math.pow(10, sliderValue);
}

// Percentage distance from 100% (exaggeration === 1) within which the slider
// snaps to exactly 100%.
const SNAP_TO_100_TOLERANCE = 0.1;

function snappedExaggeration(sliderValue: number): number {
  const exaggeration = sliderToExaggeration(sliderValue);
  return Math.abs(exaggeration - 1) <= SNAP_TO_100_TOLERANCE ? 1 : exaggeration;
}

function AppearancePicker() {
  const { preference } = useAppearance();
  const labelId = React.useId();
  return (
    <FormControl sx={{ display: "flex", alignItems: "flex-start", mt: 2 }}>
      <FormLabel
        id={labelId}
        sx={{ fontSize: "1.15rem", color: "text.primary" }}
      >
        Appearance
      </FormLabel>
      <RadioGroup
        aria-labelledby={labelId}
        value={preference}
        onChange={(_, value) => setAppearance(value as Appearance)}
      >
        <FormControlLabel value="system" control={<Radio />} label="System" />
        <FormControlLabel value="light" control={<Radio />} label="Light" />
        <FormControlLabel value="dark" control={<Radio />} label="Dark" />
      </RadioGroup>
    </FormControl>
  );
}

export default class Settings extends React.Component<Props> {
  render() {
    return (
      <>
        <ModalHeader onClose={() => this.props.eventBus.closeSettings()}>
          <Typography variant="h5" id="modal-title">
            Settings
          </Typography>
        </ModalHeader>

        <div style={{ minWidth: 300 }}>
          <FormControl>
            <FormLabel>
              {" "}
              <Typography
                sx={{
                  fontSize: "1.15rem",
                  color: "WindowText",
                  '[data-theme="dark"] &': { color: "var(--osm-ink)" },
                }}
              >
                Unit Style{" "}
              </Typography>
            </FormLabel>
            <RadioGroup
              value={this.props.unitSystem}
              onChange={(e) => {
                const newUnitSystem = (e.target as HTMLInputElement)
                  .value as UnitSystem;
                this.props.eventBus.setUnitSystem(newUnitSystem);
              }}
            >
              <FormControlLabel
                value="metric"
                control={<Radio />}
                label="Metric"
              />
              <FormControlLabel
                value="imperial"
                control={<Radio />}
                label="Imperial"
              />
            </RadioGroup>
          </FormControl>

          <AppearancePicker />

          <div style={{ marginTop: 16 }}>
            <FormControlLabel
              control={
                <Switch
                  checked={this.props.terrainInspectorEnabled}
                  onChange={(e) =>
                    this.props.eventBus.setTerrainInspectorEnabled(
                      e.target.checked,
                    )
                  }
                />
              }
              label={
                <div>
                  <Typography sx={{ fontSize: "1rem" }}>
                    Terrain Inspector
                  </Typography>
                  <Typography
                    sx={{ fontSize: "0.8rem", color: "text.secondary" }}
                  >
                    Show elevation, slope &amp; aspect at a selected point
                  </Typography>
                </div>
              }
            />
          </div>

          <div style={{ marginTop: 16 }}>
            <FormLabel>
              <Typography sx={{ fontSize: "1rem" }}>
                Elevation Exaggeration
              </Typography>
              <Typography sx={{ fontSize: "0.8rem", color: "text.secondary" }}>
                Amplify or reduce vertical relief in 3D view
              </Typography>
            </FormLabel>
            <Box sx={{ mx: 1, mt: 1 }}>
              <Slider
                value={exaggerationToSlider(this.props.terrainExaggeration)}
                min={-1}
                max={Math.log10(20)}
                step={0.01}
                marks={[{ value: 0, label: "100%" }]}
                valueLabelDisplay="auto"
                valueLabelFormat={(value) =>
                  `${Math.round(sliderToExaggeration(value) * 100)}%`
                }
                onChange={(_, value) =>
                  this.props.eventBus.setTerrainExaggeration(
                    snappedExaggeration(value as number),
                  )
                }
              />
            </Box>
          </div>
        </div>
      </>
    );
  }
}
