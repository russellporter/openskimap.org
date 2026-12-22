import * as React from "react";

/**
 * Renders a lazily loaded overlay. Contains loading failures, so that one
 * overlay failing to load doesn't unmount all the others.
 */
export class LazyOverlay extends React.Component<
  React.PropsWithChildren<{}>,
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("Failed to show overlay:", error);
  }

  render() {
    return this.state.failed ? null : (
      <React.Suspense fallback={null}>{this.props.children}</React.Suspense>
    );
  }
}
