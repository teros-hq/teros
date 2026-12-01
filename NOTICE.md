# Teros — Copyright and License Notice

Teros
Copyright (C) 2025-2026 Teros AI, S.L. (CIF ESB88787445) and its successors and assigns.

This program is free software: you can redistribute it and/or modify it under the terms of the
GNU Affero General Public License as published by the Free Software Foundation, version 3 only
(SPDX: `AGPL-3.0-only`), supplemented by the additional terms below, which are given under
Section 7 of that license. The full license text is in [LICENSE.md](./LICENSE.md). The MCA kit and
the MCAs for third-party services are the one exception: see [below](#apache-20-parts).

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without
even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU
Affero General Public License for more details.

---

## Earlier versions

The licenses in this notice apply to **every version of Teros**, including every version published
before this notice.

---

## Additional terms under Section 7 of the GNU AGPL v3

These terms apply to Teros and to every covered work based on it. Under the last paragraph of
Section 7 they are not "further restrictions": anyone who conveys a covered work, or makes it
available over a network, must keep them and pass them on.

### 1. Author attribution — Section 7(b)

The following author attribution (the "Teros Attribution") must be preserved:

> Based on Teros by Teros AI, S.L. — https://teros.ai

1. **In the source.** This `NOTICE.md` file, and every copyright notice in the source files,
   must be kept intact in every copy of the source code of a covered work.
2. **In the interface.** Every covered work that has an interactive user interface, including one
   that users reach through a computer network (Section 13), must include the Teros Attribution
   in its Appropriate Legal Notices (Section 0 and Section 5(d)), as legible text, with
   `https://teros.ai` as a working link where the medium supports links.

The Teros Attribution is text. It does not require, and does not grant permission for, the use of
any Teros logo (see term 3).

### 2. No misrepresentation of origin — Section 7(c)

A modified version must be marked in reasonable ways as different from the original version, and
must not be presented as Teros, as an official Teros product or service, or as endorsed by
Teros AI, S.L.

### 3. Trademarks — Section 7(e)

This license does not grant any right to use the name "Teros", the Teros logos, or any other
trade name, trademark or service mark of Teros AI, S.L., except to display the Teros Attribution
required by term 1 and as allowed by the [Teros Trademark Policy](./TRADEMARKS.md).

---

## Apache-2.0 parts

The following directories are licensed under the
[Apache License, Version 2.0](https://www.apache.org/licenses/LICENSE-2.0) (SPDX: `Apache-2.0`),
not under the GNU AGPL v3 or the additional terms above, so MCAs can be built and reused anywhere:

- The MCA kit: `packages/mca-sdk`, `packages/mca-testing` and `packages/shared`.
- The MCAs for third-party services: every directory under `mcas/` whose name does not start with
  `mca.teros.`.

Each of them carries its own `LICENSE` and `NOTICE` files. Third-party names and logos in them belong to their owners and are not licensed
under either license.

---

## Brand assets

The following files are trademarks of Teros AI, S.L. They are **not** licensed under the GNU AGPL
v3 or under these additional terms. They are covered only by the
[Teros Trademark Policy](./TRADEMARKS.md):

- `docs/assets/logo.png`
- `packages/app/assets/teros-logo*`
- `packages/app/assets/icon*.png`, `packages/app/assets/app-icon*.png`,
  `packages/app/assets/adaptive-icon*.png`, `packages/app/assets/splash-icon.png`,
  `packages/app/assets/favicon.png`
- The avatars of the Teros agents: `packages/app/assets/*-avatar.*` and
  `packages/backend/static/*-avatar.*`

A modified version that is conveyed or offered to others must replace these files with its own.

---

## Commercial licensing

Teros AI, S.L. offers Teros under commercial terms for anyone who cannot meet the obligations of
the GNU AGPL v3 or of the additional terms above (for example, keeping modifications private or
removing the Teros Attribution). Contact `legal@teros.ai`.
