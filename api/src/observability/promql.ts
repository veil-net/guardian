/**
 * Escapes a label value for a PromQL matcher.
 *
 * The values interpolated anywhere in this API are a UUID and anchor's own
 * realm identifier, so neither can contain a quote today — which is exactly the
 * reasoning that stops being true the first time somebody passes one of these a
 * name. Escaped anyway, because a matcher built by string concatenation is an
 * injection site whatever is currently on the other end of it.
 */
export function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** The selector for one node's series: the label its export block stamps. */
export function nodeSelector(nodeId: string): string {
  return `{guardian_node="${escapeLabel(nodeId)}"}`;
}
