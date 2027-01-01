# Changelog

## [0.25.0](https://github.com/Einlanzerous/satlink/compare/v0.24.0...v0.25.0) (2027-01-01)


### Features

* **alerts:** link the Posted chip to the Catenary thread (SATL-221) ([#168](https://github.com/Einlanzerous/satlink/issues/168)) ([bed83b9](https://github.com/Einlanzerous/satlink/commit/bed83b956b6df73c374faa952f237019d7bc7fb2))


### Bug Fixes

* **client:** the Watched tile no longer says no incident is open while one is (SATL-222) ([#170](https://github.com/Einlanzerous/satlink/issues/170)) ([67e23a8](https://github.com/Einlanzerous/satlink/commit/67e23a8cba8b4189e117ddb0faab249fbde88e10))

## [0.24.0](https://github.com/Einlanzerous/satlink/compare/v0.23.1...v0.24.0) (2027-01-01)


### Features

* **alerts:** emoji state and a reply for recovery in alert posts (SATL-214) ([#165](https://github.com/Einlanzerous/satlink/issues/165)) ([f921be4](https://github.com/Einlanzerous/satlink/commit/f921be4afa4a1c1bb3657bc9857323e6860a3db2))
* **alerts:** summary strip, coloured incident steps, post previews and time bar (SATL-215) ([#164](https://github.com/Einlanzerous/satlink/issues/164)) ([dcf8406](https://github.com/Einlanzerous/satlink/commit/dcf8406d436b75bbfaa4a453f7154e98abcbd51b))

## [0.23.1](https://github.com/Einlanzerous/satlink/compare/v0.23.0...v0.23.1) (2026-12-31)


### Bug Fixes

* **alerts:** a retired warning wears a neutral Closed chip (SATL-203) ([#155](https://github.com/Einlanzerous/satlink/issues/155)) ([669c91a](https://github.com/Einlanzerous/satlink/commit/669c91a68a0a7acc26eab5dd8a0ed13cc115c280))
* **alerts:** label the rules dialog's cells and keep a drag from closing it (SATL-206) ([#158](https://github.com/Einlanzerous/satlink/issues/158)) ([16a96ae](https://github.com/Einlanzerous/satlink/commit/16a96ae579c1eb458683a77a67e084e13f897812))
* **client:** seed practice evidence fits its column and the Wiki path matches the check (SATL-171) ([#153](https://github.com/Einlanzerous/satlink/issues/153)) ([b9b2b4a](https://github.com/Einlanzerous/satlink/commit/b9b2b4a122c215461bc60f4a474c59493dc38861))
* **probe:** leave out a version or sha that invalid UTF-8 would have repaired (SATL-174) ([#154](https://github.com/Einlanzerous/satlink/issues/154)) ([8d40638](https://github.com/Einlanzerous/satlink/commit/8d40638c7d408b7c1c883c3f9db788b8e1dd881e))
* **server:** report the commit on a build with no release version (SATL-208) ([#162](https://github.com/Einlanzerous/satlink/issues/162)) ([0faaa24](https://github.com/Einlanzerous/satlink/commit/0faaa24c1673a2c77b8641bf0f2b9e63ef0e1436))
* **web:** draw gap and unprobed hours legibly and apart in the 24 h bars (SATL-146) ([#156](https://github.com/Einlanzerous/satlink/issues/156)) ([7bc7c52](https://github.com/Einlanzerous/satlink/commit/7bc7c52388d9c20eecb16632c94ebafb8f446656))

## [0.23.0](https://github.com/Einlanzerous/satlink/compare/v0.22.0...v0.23.0) (2026-12-31)


### Features

* **alerts:** evaluate and post feature warnings as their own incident (SATL-200) ([#147](https://github.com/Einlanzerous/satlink/issues/147)) ([1d4b717](https://github.com/Einlanzerous/satlink/commit/1d4b717275674261f17bcc4809726548f7f1e8e5))
* **alerts:** warnings group on GET /api/alerts and the alerts page (SATL-201) ([#148](https://github.com/Einlanzerous/satlink/issues/148)) ([08696c9](https://github.com/Einlanzerous/satlink/commit/08696c9d2663a88d83ada07ef64b971e57751abf))
* **probe:** read a named optional feature from /healthz (SATL-199) ([#146](https://github.com/Einlanzerous/satlink/issues/146)) ([f3ad283](https://github.com/Einlanzerous/satlink/commit/f3ad2838ee50d89d734f14d8e8da67b037ab0afd))


### Maintenance

* **client:** free ports for the e2e smoke and typecheck client/e2e (SATL-113) ([#145](https://github.com/Einlanzerous/satlink/issues/145)) ([bb7e44c](https://github.com/Einlanzerous/satlink/commit/bb7e44c50a5230a22cf3f46341a1208d5364d500))

## [0.22.0](https://github.com/Einlanzerous/satlink/compare/v0.21.0...v0.22.0) (2026-12-30)


### Features

* **alerts:** Alerts page, GET /api/alerts and the open-alerts tile (SATL-185) ([#142](https://github.com/Einlanzerous/satlink/issues/142)) ([03e2719](https://github.com/Einlanzerous/satlink/commit/03e27191c935f52fa017d8fd0c4d983c18230700))
* **alerts:** check amber's /readyz directly (SATL-192) ([#140](https://github.com/Einlanzerous/satlink/issues/140)) ([56064e4](https://github.com/Einlanzerous/satlink/commit/56064e4b6dc66d24cd4333cdef9d217e77682e7a))
* **alerts:** incidents and incident_events tables, separate evaluate and post tasks (SATL-40) ([#139](https://github.com/Einlanzerous/satlink/issues/139)) ([5216283](https://github.com/Einlanzerous/satlink/commit/52162830a19cc0ef076d1fcf030ff043370e6636))
* **alerts:** retry Catenary posts for 24 hours with the same client_id (SATL-184) ([#141](https://github.com/Einlanzerous/satlink/issues/141)) ([b37bc4b](https://github.com/Einlanzerous/satlink/commit/b37bc4b8d0d5ba10510198932c83b59f9541b66b))


### Bug Fixes

* **alerts:** a stopped or removed container posts DOWN (SATL-181) ([#138](https://github.com/Einlanzerous/satlink/issues/138)) ([789ce45](https://github.com/Einlanzerous/satlink/commit/789ce450bac4c6d2f60ca6ab4eeaee6c3038196a))
* **alerts:** watch alembic, paquebot and postgres-paquebot; report compose drift (SATL-195) ([#137](https://github.com/Einlanzerous/satlink/issues/137)) ([587f8fd](https://github.com/Einlanzerous/satlink/commit/587f8fdd2866bdc76ad98190f13321c969e8e041))

## [0.21.0](https://github.com/Einlanzerous/satlink/compare/v0.20.1...v0.21.0) (2026-12-27)


### Features

* **client:** new satellite mark for the favicon, touch icon and sidebar (SATL-194) ([#135](https://github.com/Einlanzerous/satlink/issues/135)) ([3a76931](https://github.com/Einlanzerous/satlink/commit/3a7693135ef30bddaded8dca35ff46ccad5b8e1b))

## [0.20.1](https://github.com/Einlanzerous/satlink/compare/v0.20.0...v0.20.1) (2026-12-14)


### Bug Fixes

* **alerts:** drop uptime-kuma from the watch list (SATL-191) ([#132](https://github.com/Einlanzerous/satlink/issues/132)) ([ede816a](https://github.com/Einlanzerous/satlink/commit/ede816ac29b30eca4f9581130e04f8de1c962385))

## [0.20.0](https://github.com/Einlanzerous/satlink/compare/v0.19.1...v0.20.0) (2026-12-14)


### Features

* **alerts:** post down and recovered messages to Catenary (SATL-39) ([#124](https://github.com/Einlanzerous/satlink/issues/124)) ([4eb77d7](https://github.com/Einlanzerous/satlink/commit/4eb77d793361e2acb27f2c756f6bb48bb3f61893))
* **alerts:** watch every compose service and check Ollama, Open WebUI and Copyparty (SATL-183) ([#125](https://github.com/Einlanzerous/satlink/issues/125)) ([749057c](https://github.com/Einlanzerous/satlink/commit/749057cb082e7760cdecf49b9c185695990f2220))

## [0.19.1](https://github.com/Einlanzerous/satlink/compare/v0.19.0...v0.19.1) (2026-12-14)


### Maintenance

* **ci:** move CI, image and release jobs to GitHub-hosted runners (SATL-187) ([#126](https://github.com/Einlanzerous/satlink/issues/126)) ([3cfa2fa](https://github.com/Einlanzerous/satlink/commit/3cfa2fa0f35933717ba51262d962a63766bf4ca5))
* **ci:** run the router-alias check from a host timer and retire the runner (SATL-188) ([#127](https://github.com/Einlanzerous/satlink/issues/127)) ([eeef51b](https://github.com/Einlanzerous/satlink/commit/eeef51b92d7e457369946d766c4ad4baed05f9bc))

## [0.19.0](https://github.com/Einlanzerous/satlink/compare/v0.18.0...v0.19.0) (2026-12-13)


### Features

* **web:** equal box charts with a hover readout, container search and sorting (SATL-180) ([#121](https://github.com/Einlanzerous/satlink/issues/121)) ([295db47](https://github.com/Einlanzerous/satlink/commit/295db479ef9b5abdacb4f101cf0903e945401318))


### Bug Fixes

* **box:** read the 7 d and 30 d charts from hourly rollups (SATL-178) ([#122](https://github.com/Einlanzerous/satlink/issues/122)) ([2a2536e](https://github.com/Einlanzerous/satlink/commit/2a2536e14f316be5664b299649abbbf604c73e5d))

## [0.18.0](https://github.com/Einlanzerous/satlink/compare/v0.17.0...v0.18.0) (2026-12-13)


### Features

* **web:** Delivery board from the stored ledger samples (SATL-143) ([#118](https://github.com/Einlanzerous/satlink/issues/118)) ([d9ea4cc](https://github.com/Einlanzerous/satlink/commit/d9ea4cc435742816c7b873f42c8ebbee76eb6a94))
* **web:** The box page over GET /api/box (SATL-142) ([#119](https://github.com/Einlanzerous/satlink/issues/119)) ([414a771](https://github.com/Einlanzerous/satlink/commit/414a7716042bf82742e00f54fabf840fbc563efa))

## [0.17.0](https://github.com/Einlanzerous/satlink/compare/v0.16.0...v0.17.0) (2026-12-13)


### Features

* **api:** GET /api/evals and the Overview evals panel (SATL-164) ([#114](https://github.com/Einlanzerous/satlink/issues/114)) ([0267768](https://github.com/Einlanzerous/satlink/commit/0267768710476b2fb1263e7302f1121a1c185b7b))
* **collector:** pr-rounds collector reading Switchyard's PR-review aggregate (SATL-163) ([#113](https://github.com/Einlanzerous/satlink/issues/113)) ([1e26500](https://github.com/Einlanzerous/satlink/commit/1e2650072d7fc3a7fb6e0b3f9474f6c5e43cae43))
* **web:** Evals board with not_wired tiles labelled (SATL-165) ([#115](https://github.com/Einlanzerous/satlink/issues/115)) ([5e9bae4](https://github.com/Einlanzerous/satlink/commit/5e9bae40621e138c7c3eed00fc97a7c765c91c78))


### Bug Fixes

* **collector:** drop an unstorable version or sha instead of losing the probe batch (SATL-150) ([#112](https://github.com/Einlanzerous/satlink/issues/112)) ([70d1420](https://github.com/Einlanzerous/satlink/commit/70d1420583d8b2779303fee7e0ead1376ee082c3))

## [0.16.0](https://github.com/Einlanzerous/satlink/compare/v0.15.1...v0.16.0) (2026-12-13)


### Features

* **access:** admit every Access-authenticated caller, drop the email allowlist (SATL-173) ([#110](https://github.com/Einlanzerous/satlink/issues/110)) ([ba3be74](https://github.com/Einlanzerous/satlink/commit/ba3be741f611213bb8fdd14a58c629378f02b994))

## [0.15.1](https://github.com/Einlanzerous/satlink/compare/v0.15.0...v0.15.1) (2026-12-08)


### Bug Fixes

* **practices:** match cook_book to its portfolio name, Commonplace (SATL-169) ([#108](https://github.com/Einlanzerous/satlink/issues/108)) ([e913613](https://github.com/Einlanzerous/satlink/commit/e91361355cdaeeaeeef047a67138726e47777dad))

## [0.15.0](https://github.com/Einlanzerous/satlink/compare/v0.14.3...v0.15.0) (2026-12-07)


### Features

* **collector:** llm-usage collector and panels.llmUsage on the Overview API (SATL-102) ([#104](https://github.com/Einlanzerous/satlink/issues/104)) ([e146bfd](https://github.com/Einlanzerous/satlink/commit/e146bfd7519c0a60e699123a045162c96edc05d9))
* **web:** LLM usage card on the Overview from the LlmUsage frames (SATL-102) ([#105](https://github.com/Einlanzerous/satlink/issues/105)) ([0f438dc](https://github.com/Einlanzerous/satlink/commit/0f438dcb4312f173cb1526671e381de0cbc8900c))


### Bug Fixes

* **collector:** extract a shared Switchyard read client and move the ledger onto it (SATL-102) ([#103](https://github.com/Einlanzerous/satlink/issues/103)) ([cb3d2ba](https://github.com/Einlanzerous/satlink/commit/cb3d2bac0998e62fe14d5963c725818da115866a))

## [0.14.3](https://github.com/Einlanzerous/satlink/compare/v0.14.2...v0.14.3) (2026-12-03)


### Bug Fixes

* **collector:** do not stack statfs calls on a blocked mount (SATL-155) ([#99](https://github.com/Einlanzerous/satlink/issues/99)) ([68fbfc6](https://github.com/Einlanzerous/satlink/commit/68fbfc6ecd69f781a737b7c5943e3f6c7816cf97))
* **web:** same tooltip for readings with no value on the Services page (SATL-160) ([#101](https://github.com/Einlanzerous/satlink/issues/101)) ([2431c30](https://github.com/Einlanzerous/satlink/commit/2431c3085fc6f84cfab29eb2b0f5790540c6c816))
* **web:** say in words when a board's files fail again after its one load (SATL-159) ([#100](https://github.com/Einlanzerous/satlink/issues/100)) ([1b5dd7e](https://github.com/Einlanzerous/satlink/commit/1b5dd7e3efca3cd4bc03cbeb760f717f5d9296b8))

## [0.14.2](https://github.com/Einlanzerous/satlink/compare/v0.14.1...v0.14.2) (2026-12-02)


### Bug Fixes

* **web:** show the unprobed sentence as a tooltip on the label (SATL-160) ([#97](https://github.com/Einlanzerous/satlink/issues/97)) ([e8afa31](https://github.com/Einlanzerous/satlink/commit/e8afa316330f6d1970a9df7b7bf9bf73d05380aa))

## [0.14.1](https://github.com/Einlanzerous/satlink/compare/v0.14.0...v0.14.1) (2026-12-02)


### Bug Fixes

* **web:** recover from connection loss without a manual refresh (SATL-157) ([#95](https://github.com/Einlanzerous/satlink/issues/95)) ([6342b4e](https://github.com/Einlanzerous/satlink/commit/6342b4ee2bc25900aeb0d161e8937e2896df6ecc))

## [0.14.0](https://github.com/Einlanzerous/satlink/compare/v0.13.0...v0.14.0) (2026-12-01)


### Features

* **host:** collect CPU, load, uptime, temperatures and GPU fan (SATL-158) ([#93](https://github.com/Einlanzerous/satlink/issues/93)) ([031b110](https://github.com/Einlanzerous/satlink/commit/031b11038b1b0cb5e818e2996f1a4ee3ebb9255f))


### Bug Fixes

* **overview:** declare the codedrip router intentional (SATL-156) ([#92](https://github.com/Einlanzerous/satlink/issues/92)) ([6eeefac](https://github.com/Einlanzerous/satlink/commit/6eeeface361aa041c0e00757c0fe97daef507aaf))

## [0.13.0](https://github.com/Einlanzerous/satlink/compare/v0.12.1...v0.13.0) (2026-11-30)


### Features

* **host:** read GPU memory from sysfs (SATL-63) ([#88](https://github.com/Einlanzerous/satlink/issues/88)) ([69f38a8](https://github.com/Einlanzerous/satlink/commit/69f38a8fbfa1c8dba9155aeece12c0a1b3ce5453))
* **probe:** derive unprobed targets from the construct.unprobed label (SATL-135) ([#89](https://github.com/Einlanzerous/satlink/issues/89)) ([3db1f9b](https://github.com/Einlanzerous/satlink/commit/3db1f9bbba6a4996de96400509afc6fd7327205d))

## [0.12.1](https://github.com/Einlanzerous/satlink/compare/v0.12.0...v0.12.1) (2026-11-30)


### Bug Fixes

* **web:** put the services legend behind an info tooltip and widen squeezed notes (SATL-151) ([#86](https://github.com/Einlanzerous/satlink/issues/86)) ([36e65c1](https://github.com/Einlanzerous/satlink/commit/36e65c18bce6d8e5695205a4c8443885357e51c8))

## [0.12.0](https://github.com/Einlanzerous/satlink/compare/v0.11.2...v0.12.0) (2026-11-29)


### Features

* **probe:** read started_at and migrations, derive from the healthz-port label (SATL-129) ([#84](https://github.com/Einlanzerous/satlink/issues/84)) ([754cd14](https://github.com/Einlanzerous/satlink/commit/754cd14a37f391a89c464261ce4bae9dcae7721a))

## [0.11.2](https://github.com/Einlanzerous/satlink/compare/v0.11.1...v0.11.2) (2026-11-29)


### Bug Fixes

* **web:** label the Online tile and name the people card for the service (SATL-147) ([#82](https://github.com/Einlanzerous/satlink/issues/82)) ([a0bd046](https://github.com/Einlanzerous/satlink/commit/a0bd0461a6aa6d061663bb45c63849fd220dcf33))

## [0.11.1](https://github.com/Einlanzerous/satlink/compare/v0.11.0...v0.11.1) (2026-11-29)


### Bug Fixes

* **overview:** fit the services table to its card at the design's row height (SATL-138) ([#79](https://github.com/Einlanzerous/satlink/issues/79)) ([6ac845e](https://github.com/Einlanzerous/satlink/commit/6ac845e0ece91b3d92ccb52572f49bd2170cb339))
* **web:** bring the Service page header and layout back to the design (SATL-140) ([#80](https://github.com/Einlanzerous/satlink/issues/80)) ([12ba8bb](https://github.com/Einlanzerous/satlink/commit/12ba8bb3697c65f7e0f6409fe97f7f80541e611b))

## [0.11.0](https://github.com/Einlanzerous/satlink/compare/v0.10.2...v0.11.0) (2026-11-29)


### Features

* **overview:** design navigation, range picker and Ask Relay; remove updated and Refresh (SATL-141) ([#75](https://github.com/Einlanzerous/satlink/issues/75)) ([408ef92](https://github.com/Einlanzerous/satlink/commit/408ef92a1094e7caa62b6dc99bd55a0b5dd3a370))
* **services:** searchable list of every service, reached from the menu and View all (SATL-145) ([#76](https://github.com/Einlanzerous/satlink/issues/76)) ([ae4a85c](https://github.com/Einlanzerous/satlink/commit/ae4a85ca8bf12fc8c19024bb76bf9c9245dfcd6d))

## [0.10.2](https://github.com/Einlanzerous/satlink/compare/v0.10.1...v0.10.2) (2026-11-28)


### Bug Fixes

* **overview:** show prod only, mark unreachable networks unprobed (SATL-115) ([#73](https://github.com/Einlanzerous/satlink/issues/73)) ([9c49d43](https://github.com/Einlanzerous/satlink/commit/9c49d43b33d0c2d6b5b399d8c479a169d6d17caa))

## [0.10.1](https://github.com/Einlanzerous/satlink/compare/v0.10.0...v0.10.1) (2026-11-28)


### Bug Fixes

* **client:** put the theme switch beside the collapse button in a narrower sidebar (SATL-114) ([#71](https://github.com/Einlanzerous/satlink/issues/71)) ([4a5c72c](https://github.com/Einlanzerous/satlink/commit/4a5c72c86076058a0afceb0158dbf6cbc7e9f29f))

## [0.10.0](https://github.com/Einlanzerous/satlink/compare/v0.9.1...v0.10.0) (2026-11-23)


### Features

* **overview:** replace the Practices and Evals KPI stubs with the design's panels (SATL-110) ([#67](https://github.com/Einlanzerous/satlink/issues/67)) ([fc9cadc](https://github.com/Einlanzerous/satlink/commit/fc9cadcbbf040623fb2626039e5105f05eeac15d))

## [0.9.1](https://github.com/Einlanzerous/satlink/compare/v0.9.0...v0.9.1) (2026-11-23)


### Bug Fixes

* **web:** lazy routes, Firefox 160 floor, inert phone nav (SATL-111) ([#68](https://github.com/Einlanzerous/satlink/issues/68)) ([f80e329](https://github.com/Einlanzerous/satlink/commit/f80e329d22b2dd0612e2638bd09ccf3484004eb4))

## [0.9.0](https://github.com/Einlanzerous/satlink/compare/v0.8.0...v0.9.0) (2026-11-23)


### Features

* **probe:** probe the estate wiki and drift-check its compose block (SATL-100) ([#65](https://github.com/Einlanzerous/satlink/issues/65)) ([ac9eb33](https://github.com/Einlanzerous/satlink/commit/ac9eb3338f2f69c41d690268e01ac0481412aaf8))


### Bug Fixes

* **client:** put the active-users caption beside its count (SATL-109) ([#66](https://github.com/Einlanzerous/satlink/issues/66)) ([60c95bb](https://github.com/Einlanzerous/satlink/commit/60c95bb0e86f5de6c5655244a30ba03460a4bd73))
* **test:** wait for in-flight runs before stopping the scheduler (SATL-108) ([#63](https://github.com/Einlanzerous/satlink/issues/63)) ([94e4086](https://github.com/Einlanzerous/satlink/commit/94e40860b6aaeea3bc1caed9a4740419f5be467b))

## [0.8.0](https://github.com/Einlanzerous/satlink/compare/v0.7.2...v0.8.0) (2026-11-22)


### Features

* **overview:** Argosy watching now and Lyceum active in 15 minutes (SATL-32) ([#60](https://github.com/Einlanzerous/satlink/issues/60)) ([ceb2083](https://github.com/Einlanzerous/satlink/commit/ceb208302e4b0b7ed776df8401f7955a26c81c08))


### Bug Fixes

* **collector:** read the count-only active-users endpoints (SATL-107) ([#62](https://github.com/Einlanzerous/satlink/issues/62)) ([7139d39](https://github.com/Einlanzerous/satlink/commit/7139d39bc5fd2e2c25ec8985d9d28924b229649f))

## [0.7.2](https://github.com/Einlanzerous/satlink/compare/v0.7.1...v0.7.2) (2026-11-20)


### Bug Fixes

* **probe:** state why a non-/healthz healthcheck target is unprobed (SATL-101) ([#56](https://github.com/Einlanzerous/satlink/issues/56)) ([c2ad61e](https://github.com/Einlanzerous/satlink/commit/c2ad61ed2e07ddcf7acf660473cee9e1f6875ccd))
* **router-aliases:** run the verifier daily on the runner (SATL-96) ([#57](https://github.com/Einlanzerous/satlink/issues/57)) ([8309b5a](https://github.com/Einlanzerous/satlink/commit/8309b5a9bef4468af1710fdec4df2b5386b85e4e))

## [0.7.1](https://github.com/Einlanzerous/satlink/compare/v0.7.0...v0.7.1) (2026-11-19)


### Bug Fixes

* **client:** truncate long container names on Overview (SATL-97) ([#54](https://github.com/Einlanzerous/satlink/issues/54)) ([2970501](https://github.com/Einlanzerous/satlink/commit/29705010ecea3cb1de552e5a4ecbdc7315c51873))

## [0.7.0](https://github.com/Einlanzerous/satlink/compare/v0.6.0...v0.7.0) (2026-11-17)


### Features

* **overview:** intentional router rows and a three-number traffic reading (SATL-94) ([#52](https://github.com/Einlanzerous/satlink/issues/52)) ([3158c5a](https://github.com/Einlanzerous/satlink/commit/3158c5a43948db895377f5cd973c4b733f7bb14c))
* **probe:** satlink self row in the services list (SATL-91) ([#51](https://github.com/Einlanzerous/satlink/issues/51)) ([66f66ac](https://github.com/Einlanzerous/satlink/commit/66f66aced31905f5222aa4bf42dc6e2c0a32cf71))

## [0.6.0](https://github.com/Einlanzerous/satlink/compare/v0.5.1...v0.6.0) (2026-11-16)


### Features

* **overview:** alias table for routers not named after a service (SATL-48) ([#49](https://github.com/Einlanzerous/satlink/issues/49)) ([2394245](https://github.com/Einlanzerous/satlink/commit/239424551e90b81c572086b85ff1a57da1ca023a))
* **ui:** show the running version in the app and the API (SATL-87) ([#48](https://github.com/Einlanzerous/satlink/issues/48)) ([d31d66a](https://github.com/Einlanzerous/satlink/commit/d31d66ac73c35b60aa2d7bdbae840d30ca6a35ec))

## [0.5.1](https://github.com/Einlanzerous/satlink/compare/v0.5.0...v0.5.1) (2026-11-15)


### Bug Fixes

* **docker:** ship client/public in the image so the favicon is served (SATL-86) ([#45](https://github.com/Einlanzerous/satlink/issues/45)) ([a840236](https://github.com/Einlanzerous/satlink/commit/a8402360fed6a4e1249c94fdf7e28382c62c7325))


### Maintenance

* move Satlink CI to the self-hosted runner (SATL-89) ([#46](https://github.com/Einlanzerous/satlink/issues/46)) ([b9cc0a6](https://github.com/Einlanzerous/satlink/commit/b9cc0a6180660d2afd2852a726c8e9b045042f59))

## [0.5.0](https://github.com/Einlanzerous/satlink/compare/v0.4.0...v0.5.0) (2026-11-15)


### Features

* **client:** favicon and touch icon from the Satlink mark (SATL-67) ([#39](https://github.com/Einlanzerous/satlink/issues/39)) ([f194ba3](https://github.com/Einlanzerous/satlink/commit/f194ba3925a5e8073ec2487323f42e48845897b9))
* **server:** per-container memory samples (SATL-45) ([#43](https://github.com/Einlanzerous/satlink/issues/43)) ([fbcc0b4](https://github.com/Einlanzerous/satlink/commit/fbcc0b4cb2d66d7b346c6ccadb1930bf8ab74bb7))


### Maintenance

* **docs:** cut CLAUDE.md to the rules an agent cannot see from the code (SERV-317) ([#40](https://github.com/Einlanzerous/satlink/issues/40)) ([62c9742](https://github.com/Einlanzerous/satlink/commit/62c9742666bcc9eb86df6b4700d692b9131bb668))
* **docs:** restore CLAUDE.md invariant numbers (SERV-317) ([#42](https://github.com/Einlanzerous/satlink/issues/42)) ([77a9bf8](https://github.com/Einlanzerous/satlink/commit/77a9bf8a1c85c47e13a078441d42ada9dac6732f))

## [0.4.0](https://github.com/Einlanzerous/satlink/compare/v0.3.1...v0.4.0) (2026-11-14)


### Features

* **server:** configurable bind address via HOST (SATL-46) ([#37](https://github.com/Einlanzerous/satlink/issues/37)) ([1b52cdf](https://github.com/Einlanzerous/satlink/commit/1b52cdf41b376ed0c02bb13f74e9b07c2a9834df))


### Bug Fixes

* **client:** show chart ticks in 12-hour am/pm (SATL-65) ([#36](https://github.com/Einlanzerous/satlink/issues/36)) ([5068b7c](https://github.com/Einlanzerous/satlink/commit/5068b7c4ef4356d60139a45e0c6b62e7d1648f12))

## [0.3.1](https://github.com/Einlanzerous/satlink/compare/v0.3.0...v0.3.1) (2026-11-14)


### Bug Fixes

* **client:** draw service traffic as one plot with its own 5xx scale (SATL-64) ([#34](https://github.com/Einlanzerous/satlink/issues/34)) ([c92d974](https://github.com/Einlanzerous/satlink/commit/c92d97443bc2c043e2f46f54f3e1b0b8c90fda9b))

## [0.3.0](https://github.com/Einlanzerous/satlink/compare/v0.2.0...v0.3.0) (2026-11-14)


### Features

* **client:** one collapsible storage tile with stacked bars and threshold colours (SATL-62) ([#33](https://github.com/Einlanzerous/satlink/issues/33)) ([44b2e42](https://github.com/Einlanzerous/satlink/commit/44b2e42d8f8dec5dcd245618742710e23ed4651e))
* **client:** sidebar collapse arrow, theme in sidebar, scope and refresh in header (SATL-60) ([#31](https://github.com/Einlanzerous/satlink/issues/31)) ([677dc5c](https://github.com/Einlanzerous/satlink/commit/677dc5c47fe32646b3e79cc9855db372bf79f7f3))

## [0.2.0](https://github.com/Einlanzerous/satlink/compare/v0.1.0...v0.2.0) (2026-11-14)


### Features

* **access:** verify the Cloudflare Access assertion at the origin and retire the bearer gate (SATL-56) ([#29](https://github.com/Einlanzerous/satlink/issues/29)) ([9a1ba7e](https://github.com/Einlanzerous/satlink/commit/9a1ba7ec71cdbdecba3c9db4d91a7134ea1b52fc))
* **docker:** read container state from a host exporter's file (SATL-57) ([#30](https://github.com/Einlanzerous/satlink/issues/30)) ([66ee48f](https://github.com/Einlanzerous/satlink/commit/66ee48fb07899faef5157ef771dde889f5ad33fb))
* **practices:** cut the Dispatch column (SATL-52) ([#25](https://github.com/Einlanzerous/satlink/issues/25)) ([fcdf9d6](https://github.com/Einlanzerous/satlink/commit/fcdf9d6fdb824e880a819dfdcd81afb1e85bcb23))
* **practices:** define the Plan doctrine practice (SATL-53) ([#26](https://github.com/Einlanzerous/satlink/issues/26)) ([572955b](https://github.com/Einlanzerous/satlink/commit/572955b01ae662c8d1103ae231195fcfee2b2239))
* **practices:** stale-config rules for the PR reviewer caller (SATL-54) ([#27](https://github.com/Einlanzerous/satlink/issues/27)) ([7b2f37d](https://github.com/Einlanzerous/satlink/commit/7b2f37d201a34fced521030787b68c8bd763d6e7))
* **server:** serve the built client from the Satlink process (SATL-55) ([#28](https://github.com/Einlanzerous/satlink/issues/28)) ([8717d62](https://github.com/Einlanzerous/satlink/commit/8717d62be950aa13fb0735f622fc4c7c458a89c5))


### Bug Fixes

* **image:** harden the image workflow guards (SATL-50 follow-up) ([#23](https://github.com/Einlanzerous/satlink/issues/23)) ([201e23d](https://github.com/Einlanzerous/satlink/commit/201e23d23f7efb8d71f2432be237988631df844b))

## 0.1.0 (2026-11-12)


### Features

* **client:** add the app shell, design tokens and navigation (SATL-14) ([#2](https://github.com/Einlanzerous/satlink/issues/2)) ([c86a1b9](https://github.com/Einlanzerous/satlink/commit/c86a1b923436db7570c234d9a7ce9f314917d6c6))
* **client:** add the Overview board (SATL-29) ([#16](https://github.com/Einlanzerous/satlink/issues/16)) ([059ba0e](https://github.com/Einlanzerous/satlink/commit/059ba0e99a7a4f0a3f3583c96fd6ba2a894e4e9e))
* **client:** add the Practices board (SATL-36) ([#19](https://github.com/Einlanzerous/satlink/issues/19)) ([372fbde](https://github.com/Einlanzerous/satlink/commit/372fbde9cbb5a4be03b0b9ed41b67c0e25b6ab68))
* **client:** add the Service drill-down board (SATL-47) ([#20](https://github.com/Einlanzerous/satlink/issues/20)) ([76e82cf](https://github.com/Einlanzerous/satlink/commit/76e82cf28fbccfbe7f6dabd4f9b4bd8b8f03728a))
* **env:** allow cleartext http to one named host for Switchyard (SATL-49) ([#21](https://github.com/Einlanzerous/satlink/issues/21)) ([57f920b](https://github.com/Einlanzerous/satlink/commit/57f920b356f33a9c0d01b6e53c03174f7c92ad5c))
* **repo:** scaffold the satlink workspace, CI and doctrine (SATL-12) ([#1](https://github.com/Einlanzerous/satlink/issues/1)) ([6eccad9](https://github.com/Einlanzerous/satlink/commit/6eccad9e2fb80ae513b8be050374247039152179))
* **server:** add the collector runtime, maintenance jobs and run-status API (SATL-18) ([#9](https://github.com/Einlanzerous/satlink/issues/9)) ([2720aca](https://github.com/Einlanzerous/satlink/commit/2720aca845b0dcf6c84c78462f991c98aba74c68))
* **server:** add the delivery-ledger collector (SATL-22) ([#12](https://github.com/Einlanzerous/satlink/issues/12)) ([e73f930](https://github.com/Einlanzerous/satlink/commit/e73f9307c57360ee4393a9a770f8b5964b8fb753))
* **server:** add the host collectors and disk forecast (SATL-20) ([#13](https://github.com/Einlanzerous/satlink/issues/13)) ([fdcf46d](https://github.com/Einlanzerous/satlink/commit/fdcf46d4bb644c3aa9c83be7b8452468cbc6c18d))
* **server:** add the Overview API (SATL-28) ([#15](https://github.com/Einlanzerous/satlink/issues/15)) ([a25c529](https://github.com/Einlanzerous/satlink/commit/a25c52997afdc22214afb6b6f348c7a061b128d9))
* **server:** add the Postgres connection-count sampler (SATL-23) ([#10](https://github.com/Einlanzerous/satlink/issues/10)) ([68e330e](https://github.com/Einlanzerous/satlink/commit/68e330e99b2d3d1fabc5d079d217caf43bc266d4))
* **server:** add the practices registry, repo scoping and fail-closed reader (SATL-41) ([#4](https://github.com/Einlanzerous/satlink/issues/4)) ([23bfc18](https://github.com/Einlanzerous/satlink/commit/23bfc18b95f334f4bd516d1efc0e86111657ea3b))
* **server:** add the Practices snapshot, trend and API (SATL-35) ([#17](https://github.com/Einlanzerous/satlink/issues/17)) ([c1406eb](https://github.com/Einlanzerous/satlink/commit/c1406eb08c5bb44507682bd1605c360188a2a1be))
* **server:** add the probe and Docker-state collectors (SATL-19) ([#11](https://github.com/Einlanzerous/satlink/issues/11)) ([3bb19c0](https://github.com/Einlanzerous/satlink/commit/3bb19c03d3f1d4838c3004f9b96e944a726b897a))
* **server:** add the sample store, hourly rollups and retention (SATL-17) ([#5](https://github.com/Einlanzerous/satlink/issues/5)) ([8116a17](https://github.com/Einlanzerous/satlink/commit/8116a172cb3acfa4551b43cc646632c01910d1b0))
* **server:** add the server skeleton, /healthz contract and Dockerfile (SATL-13) ([#3](https://github.com/Einlanzerous/satlink/issues/3)) ([3e16d97](https://github.com/Einlanzerous/satlink/commit/3e16d976a66839cbd062637c6ec0e98eb1a559fe))
* **server:** add the Service drill-down API (SATL-30) ([#18](https://github.com/Einlanzerous/satlink/issues/18)) ([35d84e9](https://github.com/Einlanzerous/satlink/commit/35d84e9373d865076a768a74892416c974c6f81f))
* **server:** add the six practice checks (SATL-34) ([#8](https://github.com/Einlanzerous/satlink/issues/8)) ([dcb51f2](https://github.com/Einlanzerous/satlink/commit/dcb51f2424cfd704e3fdee05c6172f802f914584))
* **server:** add the Traefik access-log rollup collector (SATL-21) ([#14](https://github.com/Einlanzerous/satlink/issues/14)) ([76b1165](https://github.com/Einlanzerous/satlink/commit/76b1165aadb86e671e5c0cf4b73efda57c4042c1))


### Maintenance

* **release:** start satlink at 0.x with bump-minor-pre-major (SATL-15) ([#7](https://github.com/Einlanzerous/satlink/issues/7)) ([82b73a0](https://github.com/Einlanzerous/satlink/commit/82b73a04c0afde840aac9e7e281873f4b0643467))
* **repo:** initial README ([ac417a7](https://github.com/Einlanzerous/satlink/commit/ac417a73b25afb9598fa646ac1935fd5c27ce995))
