/**
 * An event any app can publish and any subscriber can receive.
 *
 * MCAs are one producer of these events today. An Agent App publishes the
 * same shape later, through whatever bus is wired, without a second protocol.
 *
 * @spec APPCAP-REQ-4
 */

export interface AppEvent {
  topic: string;
  payload: Record<string, unknown>;
}

/** The bus Automate, flows, and channel subscriptions already listen on. */
export interface AppEventBus {
  dispatch(event: AppEvent): Promise<unknown>;
}
