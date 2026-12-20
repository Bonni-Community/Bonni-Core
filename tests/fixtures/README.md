# StüberlApp-x-Vertragsprüfung

Herkunft: StueberlApp-0.2.2a-x-DEV2.zip, vorhandene Auslieferung vom 11.12.2026.

- stueberl-dev2-core-client.ts entspricht apps/api/src/modules/core/core-x.client.ts. Ausschließlich die beiden Paketimporte wurden auf die lokale Vertragskopie umgestellt.
- stueberl-dev2-contracts.ts ist die unveränderte packages/contracts/src/index.ts.

Der Client wird gegen die echte lokal gestartete Core-API geprüft. Die Fixture ersetzt weder den App-Server noch eine fachliche StüberlApp-Integration. DEV2 kennt nur Core DEV22 als geprüfte Version und meldet neuere Versionen mit dem damaligen `-x-DEV`-Format als ungetestet. Seine unveränderte Formatprüfung erkennt stabile Versionsangaben wie `0.1.23` noch nicht und weist sie als `CORE_RESPONSE_INVALID` ab. Die Prüfung dieses Veröffentlichungskandidaten bestätigt diese historische Grenze ausdrücklich; sie erklärt den alten Client nicht nachträglich für kompatibel.
