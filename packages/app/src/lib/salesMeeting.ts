export const SALES_MEETING_URL = "https://meetings-eu1.hubspot.com/maguei/demo-teros"

export function salesMeetingUrl(contact?: { email?: string; name?: string }): string {
  const params = new URLSearchParams()
  const email = contact?.email?.trim()
  const [firstName, ...rest] = (contact?.name ?? "").trim().split(/\s+/).filter(Boolean)
  if (email) params.set("email", email)
  if (firstName) params.set("firstName", firstName)
  if (rest.length > 0) params.set("lastName", rest.join(" "))
  const query = params.toString()
  return query ? `${SALES_MEETING_URL}?${query}` : SALES_MEETING_URL
}
