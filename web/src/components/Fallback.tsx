import { Component, type ReactNode } from "react";

interface Props {
  /** Shown instead when rendering `children` fails. */
  fallback: ReactNode;
  children: ReactNode;
}

/** Keeps a failure to render one answer (or to load its renderer) from blanking the whole page. */
export class Fallback extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
