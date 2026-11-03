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

/**
 * The matcher for a set of nodes' series, or null for none (ask nothing).
 *
 * **A realm's series are found by its nodes, never by `guardian_realm`.** The
 * collector stamps `guardian_node` from the token a report authenticated with
 * (`collector/config.yaml`, `resource/identity`), so that label is the node's;
 * the realm label is what the node wrote into its own export, and a machine an
 * operator has lost control of could write another realm's there, to put its
 * numbers on that realm's page or take its own off. Which nodes a realm holds
 * is the database's answer.
 */
export function nodesMatcher(nodeIds: readonly string[]): string | null {
  if (nodeIds.length === 0) return null;

  // RE2, anchored by Prometheus. The ids are UUIDs; escaped anyway, as above.
  const alternatives = nodeIds.map((id) =>
    id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  );

  return `guardian_node=~"${escapeLabel(alternatives.join('|'))}"`;
}
