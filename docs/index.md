---
layout: home

hero:
  name: TypeDaemon
  text: Home Assistant automations in TypeScript
  tagline: Write automation apps as typed TypeScript modules. TypeDaemon runs them, reloads them on change, and keeps them connected to Home Assistant and MQTT.
  actions:
    - theme: brand
      text: Get started
      link: /guides/getting-started
    - theme: alt
      text: API reference
      link: /api/
    - theme: alt
      text: GitHub
      link: https://github.com/Matchlighter/typedaemon

features:
  - title: Typed Home Assistant API
    details: Entity IDs, states and service calls are typed from your own Home Assistant instance.
    link: /guides/home-assistant
  - title: Create entities
    details: Expose sensors, switches, buttons, cameras and more to Home Assistant over MQTT or the companion integration.
    link: /guides/entities
  - title: Schedules and resumable scripts
    details: Cron, sun and time-of-day schedules. Long-running scripts can survive a restart.
    link: /guides/resumable
  - title: Live reload and dashboard
    details: Apps restart when their code or config changes. A web dashboard shows status, logs and schedules.
    link: /guides/dashboard
---
