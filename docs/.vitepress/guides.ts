// Single source for the guides sidebar/nav. Add a page here and create guides/<slug>.md.
export const guides: { text: string, slug: string }[] = [
    { text: "Getting started", slug: "getting-started" },
    { text: "Apps & config", slug: "apps-and-config" },
    { text: "Home Assistant", slug: "home-assistant" },
    { text: "Entities", slug: "entities" },
    { text: "Schedules & timers", slug: "schedules" },
    { text: "@resumable & persistence", slug: "resumable" },
    { text: "MQTT & HTTP plugins", slug: "mqtt-and-http" },
    { text: "Writing plugins", slug: "plugins" },
    { text: "Admin dashboard", slug: "dashboard" },
    { text: "CLI & SSH", slug: "cli" },
    { text: "Troubleshooting & FAQ", slug: "troubleshooting" },
];

// The "Entity domains" sidebar group. Add a page here and create guides/entities/<slug>.md.
export const entityDomains: { text: string, slug: string }[] = [
    { text: "Calendars", slug: "calendar" },
    { text: "Cameras", slug: "camera" },
    { text: "Custom entities", slug: "custom" },
    { text: "Dates and times", slug: "date-time" },
    { text: "Geo location", slug: "geo-location" },
    { text: "Infrared", slug: "infrared" },
    { text: "Media players", slug: "media-player" },
    { text: "Notify", slug: "notify" },
    { text: "Radio frequency", slug: "radio-frequency" },
    { text: "Remotes", slug: "remote" },
    { text: "To-do lists", slug: "todo" },
    { text: "Weather", slug: "weather" },
];
