@AGENTS.md

# Salonista — Claude Context

> **Read this every session.** Snapshot of what this app is, how it's wired, and the non-obvious traps that bite. If anything below conflicts with what you read in code, trust the code and update this file.

---

## TL;DR

**Salonista** is a beauty marketplace for Tunisia (`salonista.tn`) connecting four roles:

- **CLIENT** — browses offers, books one or several services in a single trip, pays online, gets a QR code, presents it at the salon.
- **PROVIDER** (`prestataire` in URLs) — a salon. Publishes discounted offers, defines opening hours; slots auto-generate; receives bookings.
- **INFLUENCER** (`influenceuse`) — accepts collaboration proposals from salons, gets one tracking link per offer, earns a commission on each conversion within 7 days.
- **ADMIN** — moderation: users, offers, reservations, commissions.

Deployed on **Amazon Lightsail Ubuntu** behind **Nginx + PM2** with **PostgreSQL** and **Cloudflare DNS** (DNS-only, grey cloud). Push to `main` → GitHub Actions SSHes the server and runs `scripts/deploy/deploy.sh`.

A fuller human-oriented narrative lives in [CONTEXT.md](CONTEXT.md) — read it once for background. This file is the agent operating manual.

---

## Hard rules — read before editing anything

1. **Next.js 16.2 is not your training data.** Read `node_modules/next/dist/docs/` (or the official 16 docs) before assuming an API exists. App Router conventions, route handlers, `useSearchParams` rules, and image optimization all changed.
2. **Use `<UploadedImage>` for any `/uploads/...` path.** Never `<Image>` directly — the optimizer can't see files written after build, and you'll ship 400s. See [src/components/uploaded-image.tsx](src/components/uploaded-image.tsx).
3. **Wrap pages that call `useSearchParams()` in `<Suspense>`.** Login, register, verification, payment, reservation already do this — keep the pattern.
4. **Set `sizes` whenever `<Image fill>` is used.** Next logs warnings otherwise.
5. **`localPatterns` in [next.config.ts](next.config.ts)** must list every public path that the optimizer touches. Currently `/uploads/**` and `/images/**` — add new ones explicitly.
6. **Never run `prisma migrate dev`** against production. Schema changes go through `prisma migrate dev --name <name>` locally → commit migration → deploy runs `prisma migrate deploy`.
7. ~~**Local `npx prisma generate` is broken**~~ — **RESOLVED 2026-08-12.** This was a corrupt `node_modules`, not a project defect. `rm -rf node_modules && npm install` fixed it; `npx prisma generate` now works. The same corruption also masked **Vitest** (`npm test` → 99 tests) and **ESLint**. The generated client at `src/generated/prisma/` is **gitignored**, so run `npx prisma generate` after a fresh clone. Legacy `as never` casts remain in older route code — harmless, removable on sight. **If a tool looks broken, reinstall before designing around it.**
8. **The site is in French.** UI strings, error messages, email templates — all French. Don't translate to English without being asked.
9. **Money is `Decimal(10, 3)`** in TND (Tunisian dinar uses 3 decimals — millimes). Don't convert to `number` for arithmetic; use `Decimal` math from Prisma's runtime.

---

## Stack

| Layer | Tech |
|---|---|
| Framework | **Next.js 16.2** (App Router, Turbopack) on **Node 20** |
| UI | **React 19**, **Tailwind v4** (single `globals.css`), Playfair Display + Geist Sans |
| Auth | **NextAuth v4** (JWT strategy, Credentials + Google) |
| ORM | **Prisma 7** with `@prisma/adapter-pg`, client generated into `src/generated/prisma/` (gitignored — run `npx prisma generate`) |
| DB | **PostgreSQL** (`salonista_prod` in prod) |
| Email | **Nodemailer** + Gmail SMTP App Password |
| QR | `qrcode` package, `bcryptjs` for password hashing, `nanoid` for tokens |
| Image hosting | Local `public/uploads/` served by Nginx with 7-day cache |
| Process mgr | **PM2**, single fork instance on port 3000, see [ecosystem.config.js](ecosystem.config.js) |
| Reverse proxy | **Nginx** with three location blocks (`/`, `/uploads/`, `/_next/static`) |
| TLS | **Let's Encrypt** via certbot |
| Deploy | **GitHub Actions** SSH into Lightsail on push to `main` |

---

## Domain model

Source of truth: [prisma/schema.prisma](prisma/schema.prisma). Internalize these relationships:

```
User (role: CLIENT | PROVIDER | INFLUENCER | ADMIN)
 ├─ ProviderProfile (1:1, only for PROVIDER)
 │   ├─ openingHours: Json   ← drives slot generation
 │   ├─ Offer[] (1:N)
 │   │   ├─ durationMinutes  ← slot length
 │   │   ├─ TimeSlot[] (1:N, auto-generated for next 30 days)
 │   │   └─ CollaborationOffer[]
 │   └─ CollaborationRequest[]
 │
 ├─ InfluencerProfile (1:1, only for INFLUENCER)
 │   ├─ TrackingLink[] (1 per accepted CollaborationOffer)
 │   ├─ CollaborationRequest[]
 │   └─ Payout[]
 │
 ├─ Booking[] (clients only)
 │   ├─ BookingItem[] (1:N — multi-service cart, consecutive slots)
 │   │   ├─ Offer
 │   │   └─ TimeSlot (FK Restrict — slots can't be deleted while booked)
 │   ├─ Click? (1:1 — attribution if clicked from a tracking link)
 │   ├─ Commission? (1:1 — created at booking time)
 │   └─ Review?
 │
 └─ Review[]

Tracking attribution:
TrackingLink ──(click)──> Click ──(within 7d)──> Booking ──> Commission
                                                              ├─ providerAmount
                                                              ├─ influencerAmount = total × pct/100
                                                              └─ platformAmount   = remainder
```

Six relationships you must know cold:

1. **User → role-specific profile** (`ProviderProfile`, `InfluencerProfile`). Clients have no profile row.
2. **ProviderProfile → Offer** (1:N). Each offer has a price, category, **`durationMinutes`**, and a `photos` string array.
3. **Offer → TimeSlot** (1:N). Slots are **auto-generated** from `ProviderProfile.openingHours` + `Offer.durationMinutes` for the next 30 days. See [src/lib/slots.ts](src/lib/slots.ts) and [src/lib/opening-hours.ts](src/lib/opening-hours.ts).
4. **Booking → BookingItem → TimeSlot** (multi-service cart). One booking can include multiple consecutive offers from the **same salon**; the API allocates back-to-back slots in a single transaction.
5. **CollaborationRequest → CollaborationOffer → TrackingLink**. A salon proposes a multi-offer collab with a single commission %; if the influencer accepts, **one `TrackingLink` is created per offer** (each offer has its own shareable URL).
6. **TrackingLink → Click → Booking → Commission**. Click sets a cookie + localStorage token; if the client books within 7 days, the commission is attributed to the influencer.

### Enums to remember

- `Role`: `CLIENT | INFLUENCER | PROVIDER | ADMIN`
- `Category`: `COIFFURE | ESTHETIQUE | ONGLERIE | MASSAGE | PARFUMERIE | AUTRE`
- `BookingStatus`: `PENDING | CONFIRMED | COMPLETED | CANCELLED`
- `PaymentStatus`: `UNPAID | PAID | REFUNDED`
- `CommissionStatus`: `PENDING | PAID`
- `PayoutStatus`: `PENDING | PROCESSING | PAID | FAILED`
- `CollabStatus`: `PENDING | ACCEPTED | REJECTED`

---

## Routes

### Public

| Route | Purpose |
|---|---|
| `/` | Treatwell-inspired hero + Pinterest-style offer feed + salon cards |
| `/offres` | Searchable/filterable list (`?q=` + category) |
| `/offre/[id]` | Offer detail with **inline auth + booking** (un-logged visitor from a tracking link can register/login AND book in one form) |
| `/salon/[id]` | Salon detail with multi-service cart (`salon-client.tsx` persists draft in localStorage with 7-day TTL) |
| `/login`, `/register`, `/verification`, `/verify-email` | Auth flows |
| `/forgot-password`, `/reset-password?token=...` | Password reset |

### Dashboards (route group `(dashboard)`, shared sidebar layout)

| Route | Role | Pages |
|---|---|---|
| `/cliente` | CLIENT | bookings list, profile, payment, QR |
| `/prestataire` | PROVIDER | offers (CRUD), reservations, collaborations, profile (with opening-hours editor) |
| `/influenceuse` | INFLUENCER | collaborations (accept/refuse), tracking links, gains |
| `/admin` | ADMIN | users, offers, reservations, commissions |

Role enforcement: [src/middleware.ts](src/middleware.ts) (matcher on `/prestataire`, `/influenceuse`, `/cliente`, `/admin`). ADMIN can access any dashboard.

### API (`src/app/api/`)

- **Auth**: `[...nextauth]`, `register`, `verify-email`, `password-reset/{request,confirm}`, `auth/redirect`
- **Tracking**: `tracking/click` (sets cookie + redirects to `/offre/<id>`)
- **Offers**: `offers`, `offers/[id]`
- **Bookings**: `bookings` (multi-item POST), `client/bookings/...`, `provider/bookings/...`
- **Payment**: `payment` (POST → **410**, GET sert le QR), `payment/verify` (validation d'arrivée par le salon)
- **Reviews**: `reviews`
- **Collaborations**: `collaborations`, `collaborations/[id]` (multi-offer)
- **Influencer**: `influencer/{links,gains,stats,profile}`
- **Provider**: `provider/{profile,bookings,stats}`
- **Admin**: `admin/{users,offers,bookings,commissions,stats}`
- **Upload**: `upload` (writes `public/uploads/<uuid>.<ext>`, max 5 MB, JPG/PNG/WebP/AVIF)

---

## Brand & design system

| Token | Hex | Usage |
|---|---|---|
| `--color-brand-ink` | `#1F1A1C` | Primary text, primary buttons |
| `--color-brand-ink-soft` | `#4A4244` | Secondary text |
| `--color-brand-cream` | `#FBFAF7` | Page background |
| `--color-brand-sand` | `#F4EFE8` | Hero panel, card backgrounds |
| `--color-brand-gold` | `#D4A574` | Accent, hover, dot in logo |
| `--color-brand-gold-soft` | `#E8D2B5` | Soft gold |
| `--color-brand-line` | `#E8E2D7` | Borders |

Old aliases (`brand-bordeaux`, `brand-rose`, etc.) still work — remapped to new tokens in [src/app/globals.css](src/app/globals.css).

Typography: **Playfair Display** for headings via `.luxury-heading` (italic-friendly), **Geist Sans** for body. UI labels are uppercase with `tracking-[0.18em]`.

Wordmark: [`<Logo>`](src/components/logo.tsx) — *salon* italic + *ista* + gold dot. Two tones (`ink` for light bg, `light` for dark bg). Favicon: [src/app/icon.svg](src/app/icon.svg).

---

## Critical implementation notes

These are non-obvious things that cost real time to figure out. Preserve them when refactoring.

### 1. User uploads bypass `next/image` optimization

Next's optimizer snapshots `public/` at build time. Files written **after** build (every offer photo) become invisible to the optimizer → 400 "received null".

**Fix:** render uploaded photos with [`<UploadedImage>`](src/components/uploaded-image.tsx). Nginx serves `/uploads/` directly with 7-day caching. **Don't** bring back `<Image>` for `/uploads/` paths.

Depuis le lot C, ce composant utilise un **`loader`** plutôt que `unoptimized`
pour les images qui ont des variantes (`.webp` sous `/uploads/`) : Next
construit alors son `srcset` sur les fichiers `-400`/`-800`/`-1600` écrits au
téléversement. Les images antérieures (`.jpg`, `.png`) n'en ont pas et restent
en `unoptimized`.

**Passer `srcSet` en prop ne marche pas** — `get-img-props` fait un
`delete rest.srcSet`, et le force à `undefined` sous `unoptimized`. Le loader
est le seul point d'entrée prévu.

### 2. Tracking-link redirect uses forwarded host, not `req.url`

Behind Nginx, `req.url` resolves to `localhost:3000`. The endpoint at `src/app/api/tracking/click/route.ts` builds the redirect URL from `x-forwarded-proto` / `x-forwarded-host` (with `NEXTAUTH_URL` as fallback). If you change Nginx config, ensure these headers are forwarded.

### 3. Tracking attribution survives cross-browser pasting

When a client clicks an influencer's link in an Instagram in-app browser, opens it in a fresh browser, registers, then comes back later in Safari, the cookie won't carry. We **dual-store** the token: cookie (set in the redirect handler) **and** localStorage (set on the offer page). The `/api/bookings` call accepts an explicit `trackingToken` field as a third fallback.

### 4. Inline auth on the offer page

`/offre/[id]` shows a register/login tab inside the booking form when `!session`. The flow: register → `signIn("credentials")` → `updateSession()` → POST `/api/bookings`. The register endpoint accepts `autoVerify: true` (CLIENT role only) so the booking isn't blocked by email verification — the user verifies later, before payment.

### 5. Slot generation

When a salon edits `openingHours` or creates an offer, `regenerateOfferSlots(offerId)` (or `regenerateAllProviderSlots` for hour changes) recomputes the next 30 days of slots, **preserving existing bookings**. Booked slots (`bookedCount > 0`) are protected; only orphaned slots are deleted. See [src/lib/slots.ts](src/lib/slots.ts).

### 6. Multi-service booking is atomic

`POST /api/bookings` accepts `{ offerIds: string[], startTime: ISO }`. The server walks a cursor through consecutive slots inside a Prisma `$transaction` and validates capacity for each slot. If any slot is full, the whole booking rolls back. `BookingItem.slotId` has `onDelete: Restrict` to prevent slot deletion while booked.

### 7. Photo upload race condition

The submit button on offer create/edit forms is disabled while a photo upload is in progress (`onUploadingChange` callback on [`<ImageUpload>`](src/components/image-upload.tsx)). Without this, fast users created offers with empty `photos: []` arrays even though the file uploaded successfully.

### 8. Email verification is feature-flagged

`REQUIRE_EMAIL_VERIFICATION` env var. When `true`, new users get a verification email and can't sign in until they verify. Inline auth on the offer page bypasses this for CLIENT role only (see #4 above). Auth check: [src/lib/auth.ts:44](src/lib/auth.ts#L44).

### 9. ~~Local Prisma generate is broken~~ — RESOLVED 2026-08-12

This was a corrupt `node_modules`, not a project defect. `rm -rf node_modules && npm install` restored `npx prisma generate`, and with it **Vitest** and **ESLint**, which the same corruption had masked.

The lesson is worth keeping: a whole implementation plan was once designed around "there is no test framework here" and "typecheck reports ~80 unavoidable errors" — both false. **Reinstall before designing around a broken tool.**

### 10. JWT role refresh on every token cycle

[src/lib/auth.ts](src/lib/auth.ts) re-reads `User.role` from the DB on every JWT refresh, so admin-promotions take effect on the next request without a forced sign-out. Don't "optimize" this away.

### 11. Le QR naît avec la réservation, pas avec un paiement

Salonista n'encaisse rien : la cliente réserve en ligne et **règle au salon**.
`POST /api/bookings` pose donc `qrCode` et `status: "CONFIRMED"` dès la
création ; `paymentStatus` reste `UNPAID` — durablement, ce n'est pas un
oubli.

Trois conséquences à ne pas défaire :

- **`POST /api/payment` répond 410.** Il posait `PAID` et envoyait
  « Paiement effectué avec succès » sans qu'aucun dinar ne change de main :
  toute cliente connectée obtenait un QR valide gratuitement. Le `GET` reste,
  il sert à réafficher le QR.
- **`POST /api/payment/verify` ne contrôle plus le règlement.** Exiger
  `paymentStatus === "PAID"` rendrait tout QR invalide, puisque la cliente
  vient précisément payer sur place. L'appartenance au salon et le refus de
  double validation restent en place.
- **Ne jamais afficher `paymentStatus` à la cliente.** Il vaut toujours
  `UNPAID` et ne veut rien dire pour elle. Les écrans pivotent sur `qrVerified`
  et `status`.

La décision d'état vit dans [src/lib/booking-state.ts](src/lib/booking-state.ts)
(pur, testé). Le drapeau `PAIEMENT_EN_LIGNE_ACTIF` y rassemble ce qu'il faudra
rallumer quand un PSP tunisien sera branché.

Rattrapage des réservations d'avant, sans QR :
`npx tsx scripts/backfill-qr-reservations.ts --apply` (idempotent, inspecte par
défaut).

### 12. Comment le salon valide une arrivée

Le QR contient une **URL** (`/verification?code=BT-…`), pas un code nu : c'est
ce qui permet de le lire avec **l'appareil photo natif d'un téléphone**, sans
installer d'application. Ne le remplacez pas par un code brut.

Deux chemins mènent à la validation, tous deux vers la même page
`/verification` :

- **L'appareil photo du téléphone** — le lien s'ouvre tout seul. C'est le
  chemin principal, et il ne demande aucune application.
- **La saisie manuelle du code** (`BT-…`) sur `/verification`, quand le QR
  est abîmé ou que la cliente ne l'a plus.

**`/pos/scan` a été retiré** (octobre 2026) : un scanner intégré à la caisse
via `BarcodeDetector`, dont le support était de toute façon absent de Safari
iOS. L'appareil photo du téléphone faisait déjà le travail.
[src/lib/qr-code-reservation.ts](src/lib/qr-code-reservation.ts) est conservé
— pur et testé, il resservira si un scanner revient.

Après « Confirmer l'arrivée », un bouton **« Encaisser maintenant »** ouvre
`/pos?bookingId=…` et pré-remplit le panier — le même mécanisme que le bouton
« Encaisser » de l'agenda. Sans lui, valider et encaisser restaient deux gestes
sans lien et la caissière devait retrouver la cliente à la main.

### 13. Le chiffre d'affaires compte aussi les salons sans caisse

**`POST /api/pos/sales` exige le module POS et répond 403 sans lui.** Or les
statistiques ne comptaient que des `Sale` : un salon non abonné voyait
**« 0 TND » en permanence**, alors qu'il validait les QR de ses clientes et
encaissait au comptoir.

`/api/pos/analytics/summary` additionne désormais deux sources via
[src/lib/revenu-salon.ts](src/lib/revenu-salon.ts) (pur, 11 tests) :

- les **ventes** (`Sale`), quand le salon a la caisse ;
- les **rendez-vous terminés** (`Booking.status = COMPLETED`) **sans vente
  rattachée**, sinon.

Deux règles à ne pas défaire :

- **`aUneVente` évite le double comptage.** Quand la caisse encaisse un
  rendez-vous, elle pose `Sale.bookingId` *et* passe le `Booking` à
  `COMPLETED` — le compter des deux côtés doublerait la recette.
- **Le filtre porte sur `qrVerifiedAt`, pas `createdAt`.** Ce qui compte est
  le jour de la **visite**, pas celui de la réservation. (`Booking` n'a pas
  d'`updatedAt`.)

Les boutons « Encaisser » sont masqués sans le module — sur `/verification`
(via `caisseDisponible` renvoyé par l'API) et dans l'agenda (`peutEncaisser`).
Ils menaient à un échec silencieux : panier rempli, enregistrement en 403.

### 14. Le format d'une image se lit dans ses octets, jamais dans `file.type`

`file.type` est l'en-tête MIME **annoncé par le navigateur** : trivialement
falsifiable. L'ancienne route s'y fiait *et* tirait l'extension de
`file.name.split(".").pop()`. On déposait donc un `.html` ou un `.svg` en
déclarant `image/png` ; Nginx servant `/uploads/` en direct, le fichier
s'exécutait **en même origine que l'application**.

Trois règles, dans [src/lib/upload-image.ts](src/lib/upload-image.ts) (pur,
27 tests) et [src/app/api/upload/route.ts](src/app/api/upload/route.ts) :

1. **Le format vient de `sharp(buffer).metadata()`**, jamais de l'appelant.
   Liste blanche : `jpeg`/`png`/`webp`/`avif`. Le SVG est refusé — il peut
   porter du script.
2. **L'extension est imposée par le code** (`.webp`), jamais reprise du nom
   d'origine. Le nom de fichier est un UUID généré côté serveur.
3. **Tout est ré-encodé** en WebP 400/800/1600 px. Outre le `srcset`, le
   ré-encodage détruit toute charge utile cachée dans le fichier d'origine.

Quota : 40 envois par 24 h et par utilisateur (`UploadLog`). La clé est
`User.id`, ou l'identifiant d'employé pour une session PIN — d'où l'absence de
clé étrangère sur `UploadLog.userId`.

**Nginx n'est pas mis à jour par `deploy.sh`.** Les en-têtes `nosniff` et
`default_type` ajoutés à `setup-server.sh` doivent être appliqués à la main
sur un serveur déjà en place — voir le runbook
[scripts/deploy/README.md](scripts/deploy/README.md).

### 15. L'accès à la caisse : trois verrous, pas un

Le PIN fait 4 chiffres — 10 000 possibilités. Trois faiblesses se combinaient :
`/api/salon-pin/resolve` livrait à un **appelant anonyme** la liste complète
des employés d'un salon (donc les identifiants à mitrailler), rien ne comptait
les échecs côté fournisseur NextAuth `salon-pin` (la limite existante portait
sur `/resolve`, pas sur la validation), et le compteur vivait dans une `Map`
mémoire remise à zéro par chaque `pm2 reload`.

Ce qui protège maintenant :

- **Verrouillage** — 5 échecs → 5 minutes, persisté sur `SalonEmployee`
  (`pinFailedAttempts`, `pinLockedUntil`). Décision pure dans
  [src/lib/pin-lockout.ts](src/lib/pin-lockout.ts) (18 tests). Le verrou est
  vérifié **avant** `bcrypt.compare` — inutile d'offrir 100 ms de calcul à qui
  est déjà bloqué.
- **Limite de débit en base** (`RateLimitEntry`) sur les tentatives de PIN, sur
  `/resolve` et sur l'envoi de codes. Décision pure dans
  [src/lib/rate-limit-decision.ts](src/lib/rate-limit-decision.ts) (10 tests).
- **Appairage de l'appareil** — `POST /resolve` ne rend plus **que** le nom du
  salon et envoie un code à 6 chiffres au propriétaire ; `POST /resolve/verify`
  valide ce code et pose le cookie. Le `GET` ne rend les tuiles qu'à un
  appareil déjà appairé. Le cookie `salonista-provider` devient une preuve
  d'appairage, donc **`HttpOnly`**.
- **Verrouillage par inactivité** (4 min) — `<IdleLock>` masque l'écran et
  redemande le PIN via `/api/salon-pin/relock-verify`. Il **ne déconnecte
  pas** : le panier en cours survit, sinon la caissière désactiverait la
  protection.
- **Purge IndexedDB à la déconnexion** — `wipeOfflineDb()` **refuse** de
  s'exécuter s'il reste des ventes non synchronisées : elles ne sont nulle
  part ailleurs.

Deux règles à ne pas défaire : ne jamais distinguer « employé inconnu » de
« PIN faux » (cela révélerait quels identifiants existent), et ne jamais
renvoyer autre chose que `id`/`displayName`/`role`/`hasPin`/`avatarColor` dans
les tuiles.

### 16. L'origine publique vient de `NEXTAUTH_URL`, jamais de la requête

`publicOrigin()` lisait `x-forwarded-proto` / `x-forwarded-host`. **Nginx ne
réécrivait pas ces en-têtes** — il les transmettait tels que le client les
envoyait. N'importe qui pouvait donc appeler `/api/tracking/click` avec
`X-Forwarded-Host: evil.example` et obtenir une redirection vers son site :
exactement les liens que les influenceuses diffusent. Le QR d'une réservation
était détournable de la même façon.

`publicOrigin()` **ne prend plus d'argument** — un test le verrouille. Si le
lien est cassé en local, c'est que `NEXTAUTH_URL` manque : ne remettez pas la
lecture des en-têtes.

### 17. En-têtes de sécurité, CI, et le compilateur comme garde-fou

- **`headers()` dans [next.config.ts](next.config.ts)** applique HSTS (prod
  seulement), `X-Frame-Options`, `nosniff`, `Referrer-Policy` et
  `Permissions-Policy`. Détail et tests dans
  [src/lib/security-headers.ts](src/lib/security-headers.ts).
- **La CSP part en `Report-Only`.** Elle contient encore `'unsafe-inline'` et
  `'unsafe-eval'`, imposés par l'hydratation de Next et par Turbopack. Passer
  en mode bloquant demande des nonces par requête — chantier à part.
  `camera=()` depuis le retrait de `/pos/scan` : plus rien n'ouvre la caméra.
- **`typescript: { ignoreBuildErrors: true }` a été retiré.** Les 23 erreurs
  qu'il masquait sont corrigées : le type `Provider` était dupliqué **cinq
  fois** dans l'assistant de démarrage (d'où des types incompatibles portant
  le même nom), et trois signatures `Pick<RewardProgram, …>` exigeaient des
  `Decimal` là où seul `.toString()` était appelé. Ne le remettez pas pour
  faire passer un build.
- **[.github/workflows/ci.yml](.github/workflows/ci.yml)** bloque les PR :
  `npm install` → `prisma generate` → `tsc --noEmit` → `lint` → `test` →
  `build`. Elle lance un **vrai Postgres** et applique les migrations, ce qui
  règle l'échec de prérendu de `/sitemap.xml` visible en local (Prisma sans
  base) — et fait échouer la CI sur une migration cassée.

  `npm install` et **non `npm ci`**, comme `deploy.sh` : le lock porte des
  dépendances optionnelles WebAssembly dont npm choisit des versions
  différentes selon la version de Node. Exiger `npm ci` rendrait la CI plus
  stricte que le déploiement.

  **Le lint ne bloque pas** (`continue-on-error`). La configuration ne classe
  presque rien en `error`, et les 35 seules erreurs — règles du compilateur
  React 19 sur du code en production depuis des mois — sont rétrogradées en
  avertissement dans [eslint.config.mjs](eslint.config.mjs), avec la dette
  détaillée. Le garde-fou réel de ce projet est **`tsc --noEmit`**, qui, lui,
  est bloquant.
- **Limites de débit** sur la réinitialisation de mot de passe (5/h par IP),
  l'inscription (5/h) et la connexion (20/15 min). La première est la plus
  urgente : chaque appel consomme le quota Gmail (~500/jour, **partagé par
  toute la plateforme**) — une boucle coupait tous les e-mails de la journée.
- **`deploy.sh` sonde `/api/health`** après `pm2 reload` et échoue
  explicitement au bout de 30 s. `pm2 reload` rend la main dès que le
  processus démarre, pas quand il sert des requêtes : un déploiement cassé
  affichait « Deploy OK » alors que le site renvoyait 502.

### 18. Le rose vif est un FOND, pas une couleur de texte

`--color-rose` (`#FF5C8A`) mesure **2,94:1 sur blanc** — WCAG AA en exige 4,5:1
pour du texte. 19 éléments échouaient sur la seule page d'accueil, dont tous
les prix.

**Pour tout texte sur fond clair : `text-rose-fonce`** (`#C42A5A`, 5,49:1 sur
blanc, 5,15:1 sur crème). Cela vaut aussi pour les états `hover:` — un texte au
survol reste du texte — et pour les pictogrammes comme les étoiles de notation,
soumis au seuil de 3:1 que le rose vif n'atteint pas non plus.

Le rose vif reste légitime en **fond** de bouton : le projet y pose du prune
(5,59:1). N'y mettez jamais de blanc, qui retomberait à 2,94:1.

Seule exception conservée : le **point du logo**, signe graphique et non texte.

### 19. Images de partage et titres publiables

- **`opengraph-image.tsx`** existe pour l'accueil, `/offre/[id]` et
  `/salon/[id]`. Aucune n'existait : un lien collé dans une story Instagram
  s'affichait sans visuel, alors que toute l'acquisition passe par là. Elles
  n'embarquent **pas** la photo de l'offre — `next/og` devrait la télécharger à
  chaque génération, et la vignette casserait si le fichier manque.
  `params` y est une **promesse**, comme partout en Next 16.
- **[src/lib/offer-title.ts](src/lib/offer-title.ts)** (9 tests) refuse à la
  **publication** un titre de moins de 3 caractères ou de la forme `test\d*`.
  Trois des six offres de l'accueil s'appelaient « test » ou « test0 »,
  indexées par Google. Le contrôle ne porte que sur la publication : un salon
  garde le droit d'appeler « x » un service interne à sa caisse. Un titre qui
  *contient* « test » (« Test de coloration ») passe.
- Les offres déjà en ligne se retirent de l'index avec
  `npx tsx scripts/masquer-salons-demo.ts --apply` (inspecte par défaut). Il ne
  marque que les salons dont **toutes** les offres publiées sont des tests, et
  signale les cas mixtes sans y toucher — ils demandent une décision humaine.

### 20. La place de marché est fermée : `MARKETPLACE_PUBLIQUE`

Salonista lance **d'abord sa caisse**, gratuitement. Le drapeau
[src/lib/flags.ts](src/lib/flags.ts) tient cette décision en un seul endroit.

**Ce qu'il ferme** (`MARKETPLACE_PUBLIQUE = false`) :

| Route | Comportement |
|---|---|
| `/` | sert la **landing de la caisse** au lieu du fil d'offres |
| `/offres`, `/offre/[id]`, `/salon/[id]`, `/pro` | `redirect("/")` |
| `/register` | `redirect("/pos-start")` — il créait des comptes CLIENT et INFLUENCER qui ne menaient nulle part |
| `/sitemap.xml` | n'annonce plus que `/` et `/pos-start` |
| `/robots.txt` | interdit `/offres`, `/offre/`, `/salon/`, `/pro` |
| `<BottomNav>` | ne rend rien — ses quatre entrées mènent à la place de marché |

**Ce qui reste ouvert dans les deux cas** : `/login`, `/salon-pin`,
`/pos-start` et **toute la caisse** (`/pos/*`). Des salons s'en
servent déjà en production — les fermer couperait des clients payants… enfin,
des clients tout court, la caisse étant gratuite.

**Le `redirect()` est placé avant tout accès Prisma**, dans le corps de la
page. C'est ce qui permet à `npm run build` de prérendre `/sitemap.xml` sans
base accessible.

**Rouvrir la place de marché**, dans l'ordre :

1. Passer `MARKETPLACE_PUBLIQUE` à `true`.
2. Remettre [src/components/legacy/marketplace-home.tsx](src/components/legacy/marketplace-home.tsx)
   en `src/app/page.tsx` (l'ancienne accueil, **conservée intacte** exprès — ne
   la « nettoyez » pas et ne la supprimez pas, c'est la seule copie).
3. Retirer l'import de `landing.css` du nouveau `page.tsx`.

Aucune donnée n'est touchée entre-temps : offres, salons et réservations
restent en base, seules les **routes publiques** changent.

#### La landing elle-même

- **Trois fichiers**, tous dans [src/components/landing/](src/components/landing/) :
  `content.ts` (textes), `landing-client.tsx` (structure), `landing.css` (style).
- **Aucun texte en dur dans le JSX.** Toute chaîne ajoutée doit l'être en `fr`
  **et** en `ar` — y compris les valeurs chiffrées qui contiennent un mot
  (« 5 min », « 0 DT » deviennent « 5 دقايق », « 0 دينار »). Seuls les nombres
  purs (`35,000`) et le nom de marque restent dans le JSX.
- **`landing.css` habille `.lp-root`, jamais `<body>`** : le layout racine pose
  déjà `bg-brand-cream` et `text-brand-ink` en classes Tailwind, qu'une règle
  d'élément ne battrait pas.
- **Le `clip-path` de révélation vit sur l'`<img>` interne**, jamais sur
  l'élément observé par `IntersectionObserver`. Un élément entièrement masqué
  par `clip-path` est rapporté comme **jamais visible** : il ne se révélerait
  plus jamais.
- **La parallaxe ne se branche pas directement sur `resize`.** Elle passe par
  un intermédiaire qui vérifie `prefers-reduced-motion` — sinon une rotation de
  téléphone réécrivait les transformations chez quelqu'un qui a demandé moins
  d'animations.
- **Deux ors, deux usages.** `--champagne` (#C0A177) ne mesure que **2,21:1**
  sur l'ivoire : il est réservé aux **traits** (ligne du curseur comparatif).
  Tout ce qui se **lit** — numéros des fonctionnalités, coches, marqueur de la
  FAQ, pourtour du curseur — prend `--or-texte` (#836237, **5,04:1**).
- Les images de `/images/lp/` passent par des `<img>` simples. En les
  convertissant en `next/image`, `localPatterns` couvre déjà `/images/**` mais
  il faudra fournir `width`/`height`, ou `fill` + `sizes`.
- **La landing écrit avec les polices de la charte**, pas les siennes. Ses
  titres prennent `--font-display` (**Bricolage Grotesque**, poids 800,
  `letter-spacing: -.02em` — les valeurs de `.ds-display`) et son interface
  `--font-archivo`. Elle déclarait auparavant **Instrument Serif**, qui
  n'existait nulle part ailleurs dans Salonista : la page d'accueil n'avait
  pas la même écriture que le reste du site.
- **Le nom de marque est l'exception** : `.brand` suit
  [`<Logo>`](src/components/logo.tsx) et reste en **Playfair**, « salon » en
  italique et le point en rose (`#FF5C8A` sur fond sombre, `#C42A5A` une fois
  la barre devenue ivoire). Le passer en Bricolage donnerait deux logos
  différents selon la page.
- **La bande d'installation** (`.inst`, [bande-installation.tsx](src/components/landing/bande-installation.tsx))
  invite à installer la PWA. La décision vit dans
  [installation-pwa.ts](src/lib/installation-pwa.ts) (pur, 17 tests) — Vitest
  tourne sans DOM, c'est le seul moyen de la vérifier vraiment.
  **Deux modes** : un vrai bouton quand le navigateur émet
  `beforeinstallprompt`, et **deux étapes numérotées sur iOS** — Safari n'émet
  jamais cet événement, **aucun bouton n'y est donc possible**. Ce n'est pas
  une limite à contourner : Apple interdit à un site de déclencher
  l'installation. Les étapes montrent l'icône Partager **dessinée**, parce que
  « appuie sur Partager » ne veut rien dire pour qui ne reconnaît pas le
  symbole. Sur iOS, « Plus tard » est réduit à un lien discret : seul, il
  passerait pour l'action principale. Elle ne s'affiche ni si l'app est déjà installée,
  ni pendant les 14 jours qui suivent un « Plus tard » — mais un lien
  **« Installer l'application » reste en permanence dans le pied de page**,
  posé par un portail React dans `.foot-liens`. Sans lui, un visiteur qui
  avait fermé la bande n'avait plus AUCUN moyen d'installer pendant deux
  semaines. Ce lien ignore délibérément le report ; seule une application déjà
  installée le fait disparaître.
  Elle est en `z-index:96`, **au-dessus de `.sticky-cta`** (95) qui occupe
  déjà le bas de l'écran sur mobile ; une règle CSS remonte cette dernière de
  88px tant que la bande est là, sinon les deux se superposeraient.
- **Noto Kufi Arabic** arrive par `<link>` dans [src/app/layout.tsx](src/app/layout.tsx) :
  Bricolage n'a pas de glyphes arabes. Une **seule** règle `:is(…)` bascule
  tout ce qui est en police d'affichage — y ajouter chaque nouveau sélecteur
  qui pose `font-family:var(--display)`, sinon la ligne concernée change de
  police au milieu du texte arabe.

### 21. La fiche cliente appartient au salon, pas à la plateforme

`Customer.phone` était `@unique` **sur toute la base**. Une même personne ne
pouvait donc exister qu'une fois : le premier salon qui saisissait son numéro
« prenait » la cliente pour tous les autres.

Concrètement, un nouveau salon qui créait « Eya Alimi / 56549547 » recevait en
retour la fiche d'un **autre salon**, déjà remplie à un autre nom — et ne
pouvait pas créer la sienne, la contrainte la rejetant.

**Une cliente fréquente plusieurs salons. Chacun tient SA fiche**, avec ses
notes, son historique et sa cagnotte. L'unicité porte donc sur le **couple**
`@@unique([firstSalonId, phone])` : deux salons peuvent détenir le même
numéro, un même salon ne peut pas dupliquer une cliente.

Trois lectures fuyaient, toutes corrigées — elles cherchaient par téléphone
**sans** `firstSalonId` :

| Route | Ce qu'elle livrait |
|---|---|
| `POST /api/customers` | la fiche du salon voisin, au lieu d'en créer une |
| `GET /api/pos/customers/search` | nom, prénom et e-mail d'une cliente d'ailleurs |
| `GET /api/customers/lookup` | idem, via une branche `scope: "external"` supprimée |

Quatre règles à ne pas défaire :

- **Toute lecture de `Customer` par téléphone porte `firstSalonId`.** C'est la
  seule chose qui sépare les clientèles de deux salons.
- **`findUnique({ where: { phone } })` ne compile plus** — et c'est voulu. Le
  compilateur est ici le garde-fou : il a rattrapé trois appels que la relecture
  avait manqués.
- **`Customer.userId` a perdu son `@unique`.** Si deux salons ont chacun une
  fiche pour la même cliente inscrite sur la place de marché, les deux doivent
  pouvoir pointer vers son compte. `User.customer` est donc une **liste**, et
  `/api/cliente/fidelite` agrège les cagnottes de tous ses salons — c'est sa
  page à elle.
- **Les statistiques de `lookup` ne comptent que les visites de ce salon.**
  Ce qu'une cliente dépense chez le voisin ne le regarde pas.

La migration `20260921100000_fiche_cliente_par_salon` rattache d'abord les
fiches sans salon (via leur première réservation), puis **désambiguïse** les
doublons éventuels en suffixant leur numéro au lieu de les supprimer — des
ventes et des réservations y pendent.

### 22. La PWA n'a pas de bouton « actualiser » — il faut le fournir

Installée en `display: standalone`, la caisse n'a **pas de barre d'adresse**.
Après un déploiement, une tablette de comptoir restait donc bloquée sur
l'ancienne version, sans aucun moyen pour la caissière de la mettre à jour.

[`<RefreshButton>`](src/components/pos/refresh-button.tsx) comble ce manque,
depuis la barre du haut (icône) et le menu du compte (libellé en toutes
lettres — dans la barre, il se réduit à une icône sous 1024px).

**Ce n'est surtout pas un `location.reload()`.** Le service worker sert
`/_next/static/` en **CacheFirst pendant 30 jours** ; un rechargement nu
ramènerait du HTML frais accroché à de l'**ancien JavaScript** — un état plus
cassé que celui qu'on voulait réparer. L'ordre compte :

1. refuser s'il reste des **ventes non synchronisées** (même règle que la
   déconnexion : elles ne sont nulle part ailleurs) ;
2. vider les caches (`caches.keys` → `caches.delete`) ;
3. `registration.update()` pour aller chercher un nouveau service worker ;
4. `location.replace` — et non `reload`, qui empilerait une entrée
   d'historique à chaque clic.

**Pensez à incrémenter `SW_VERSION`** dans [public/sw.js](public/sw.js) quand
un changement doit atteindre les clients installés.

### 23. Pages légales : elles décrivent le code, pas un modèle type

`/confidentialite` et `/conditions` existent parce que **Meta les exige** pour
diffuser des publicités et tenir une Page Business — sans elles, le compte
publicitaire peut être restreint après quelques jours de diffusion, budget
déjà dépensé. La loi tunisienne n° 2004-63 les impose aussi.

Les deux pages partagent [`<LegalPage>`](src/components/legal-page.tsx) et la
classe `.legal-corps` de `globals.css`.

**La règle qui compte : chaque affirmation y est vérifiée dans le dépôt.**
Une politique fausse est pire que pas de politique. L'état vérifié au
23/09/2026 :

- **aucun traceur publicitaire** — ni pixel Meta, ni Google Analytics ;
- **aucune donnée bancaire** — rien n'est encaissé en ligne (voir note 11) ;
- sous-traitants réels : AWS (Francfort, `eu-central-1` — vérifié sur l'IP),
  Gmail, Google OAuth, Google Fonts, Cloudflare (DNS seul) ;
- cloisonnement des fiches clientes par salon (voir note 21).

**Si une de ces choses change, ces pages changent avec.** Ajouter un pixel
Meta sans mettre à jour `/confidentialite` rendrait la page mensongère — ce
qui est précisément le motif de restriction qu'on cherchait à éviter.

Les liens figurent dans le pied de la landing (`t.conf` / `t.cond`, en **fr
et ar**), sur `/login`, et **sous le bouton d'inscription de `/pos-start`** :
Meta cherche la mention de consentement sur le formulaire lui-même, pas
seulement en pied de page. Les deux routes sont annoncées dans
`sitemap.xml` même place de marché fermée.

### 24. L'espace superadmin : SUPERADMIN n'est pas un ADMIN supérieur

`/superadmin` est réservé aux fondateurs. **Les deux rôles sont disjoints** :
un ADMIN est refusé dans `/superadmin`, un SUPERADMIN n'hérite d'aucun droit
sur `/admin`. Rendre le rôle hiérarchique ferait de chaque compte admin
existant un accès fondateur — c'est précisément ce qu'on évite.

**Trois gardes, pas une** (phase 1 livrée) :

1. **`middleware.ts`** — le `matcher` est une **liste blanche de préfixes** :
   `/superadmin`, `/superadmin/:path*` ET `/superadmin-acces` y figurent
   explicitement. `/superadmin/:path*` seul ne couvrirait **pas**
   `/superadmin` lui-même.
2. **`exigerSuperadmin()`** ([superadmin-session.ts](src/lib/superadmin-session.ts))
   dans **chaque page et chaque route API**. Le middleware ne lit qu'un jeton,
   sans accès à la base : il ne peut pas vérifier la 2FA.
3. **`journaliser()`** refuse un motif de moins de 10 caractères utiles.

La décision pure vit dans [superadmin-acces.ts](src/lib/superadmin-acces.ts)
(20 tests, sans Prisma) ; le TOTP dans
[superadmin-totp.ts](src/lib/superadmin-totp.ts) (17 tests).

**Quatre points à ne pas défaire :**

- **La session courte ne passe PAS par `session.maxAge`.** Ce projet n'en
  configure aucun, donc les sessions durent 30 jours par défaut ; le
  raccourcir imposerait une reconnexion quotidienne à **tous** les
  utilisateurs, salons compris. La fraîcheur TOTP (30 min) est portée par
  `token.totpValideeA`, écrit via `update()` — le seul moyen d'écrire dans un
  JWT déjà émis.
- **`/superadmin-acces` est HORS de `/superadmin`**, à dessein. Le layout de
  `/superadmin` y redirige quand la 2FA manque ; en App Router un enfant ne
  peut pas se soustraire au layout de son parent, donc la placer sous
  `/superadmin/acces` **ferait boucler la redirection à l'infini**.
- **Le rejeu d'un code TOTP est refusé** (`totpLastUsedStep`), avec le **même
  message** qu'un code faux : les distinguer apprendrait à un attaquant que
  son code était bon mais déjà consommé.
- **Aucune route API n'écrit `role: "SUPERADMIN"`.** Un test inspecte le code
  source de toutes les routes et échoue si quelqu'un l'ajoute
  ([superadmin-pas-de-creation-web.test.ts](src/lib/superadmin-pas-de-creation-web.test.ts)).
  Le seul chemin est `npx tsx scripts/superadmin.ts promote <email> --apply`,
  qui **inspecte par défaut** et **refuse de révoquer le dernier compte**.

L'IP du journal est **hachée en SHA-256**, jamais en clair — cohérent avec ce
qu'annonce `/confidentialite`. La clé étrangère de la *cible* est `SetNull`
et non `Cascade` : si un salon ferme son compte, la trace de l'intervention
doit **survivre**.

### 25. Suivi des campagnes : anonyme, et la landing reste statique

Un lien court par campagne (`/c/<slug>`) compte le clic, pose l'attribution,
puis redirige vers la landing avec les UTM. Créer une campagne passe par
`npx tsx scripts/campagne.ts creer <slug> "<nom>" "<canal>" [budget-DT] --apply`.

**Cinq points à ne pas défaire :**

- **La landing reste STATIQUE.** Le comptage passe par une route appelée côté
  client (`/api/suivi/evenement`), pas par une écriture dans le server
  component : y écrire rendrait `/` dynamique à chaque visite et ferait perdre
  le cache sur la page la plus vue du site. Vérifier après chaque changement
  que `npm run build` affiche bien `○ /` et non `ƒ /`.
- **Le visiteur n'est qu'un nombre tiré au hasard** (128 bits, cookie
  `HttpOnly` 90 jours). Aucune IP, même hachée, aucune empreinte de
  navigateur — c'est ce qu'annonce `/confidentialite`.
- **Première touche gagne** (`fusionnerAttribution`). Un salon qui voit une
  publicité Facebook, réfléchit trois jours puis revient par Google reste
  attribué à Facebook : sinon on couperait le budget de la campagne qui
  fonctionne. 90 jours de cookie, pas 7 — un salon ne s'inscrit pas le jour
  même.
- **Le navigateur ne peut déclarer que trois étapes** (`VISITE`,
  `INSCRIPTION_DEBUT`, `APP_INSTALLEE`). Les autres se **déduisent** des
  données réelles ; les laisser déclarer permettrait de fabriquer des
  statistiques de toutes pièces.
- **`champCsv` préfixe d'une apostrophe tout ce qui commence par `=`, `+`,
  `-` ou `@`.** Sans cela Excel exécute la cellule comme une formule — un nom
  de salon suffit à déclencher l'attaque.

**Le piège qui a cassé la CI** : `<SuiviInstallation>` vit dans son **propre
fichier**, séparé de `<SuiviVisite>`. Quand les deux partageaient un module,
le build Turbopack échouait avec *« Can't resolve
'@vercel/turbopack-next/internal/font/google/font' »* et 24 erreurs sur les
faces de police — parce que `src/app/(pos)/layout.tsx` l'importe **et**
charge `next/font/google`.

Le symptôme n'apparaît **qu'au build, et seulement sans cache** : `npm run
dev` fonctionne, et un `npm run build` avec un `.next` existant passe aussi.
D'où un code vert en local et rouge dans GitHub Actions, qui part toujours
propre. **Pour reproduire : `rm -rf .next && npm run build`** — à faire avant
de pousser dès qu'un composant client est ajouté à un layout qui charge une
police.

**Deux limites connues, assumées :**

- `appinstalled` **n'existe pas sur Safari iOS** : les installations depuis un
  iPhone ne remontent pas. Le chiffre est un plancher, pas un total.
- Le filtre anti-robots est **grossier** (motifs d'user-agent). Un robot
  déguisé passe ; le détecter demanderait une empreinte de navigateur,
  c'est-à-dire exactement la collecte qu'on s'interdit.

**« Salon actif » = une vente OU une connexion d'employé** sur la fenêtre. La
définition vit dans [campagne-tableau.ts](src/lib/campagne-tableau.ts) : la
changer là-bas change tout le tableau de bord d'un coup.

### 26. Support des salons : jamais de secret en clair, jamais d'écriture en consultation

`/superadmin/salons` cherche un salon par nom, téléphone, e-mail ou matricule,
et sa fiche porte les actions de support. **Chaque action exige un motif d'au
moins 10 caractères** et passe par `journaliser()` **avant** d'agir : si le
journal échoue, l'action n'a pas lieu.

**On ne révèle JAMAIS un mot de passe ni un PIN existant.** Ils sont hachés,
donc illisibles — y compris pour nous. Deux chemins seulement : un lien de
réinitialisation vers l'adresse **déjà enregistrée** (30 min, usage unique),
ou un mot de passe temporaire **affiché une seule fois**, avec
`mustChangePassword` posé. Le mot de passe temporaire évite `0/O` et `1/l/I` :
il est dicté au téléphone.

**Le rappel de vérification d'identité est affiché AVANT l'action**, pas rangé
dans un manuel. Le risque réel du support n'est pas technique : c'est qu'un
inconnu appelle en se faisant passer pour un salon.

**Trois points à ne pas défaire :**

- **La suspension est contrôlée dans `requireEmployee`, PAS dans
  `requirePermission`.** Plus de vingt routes de la caisse appellent le
  premier directement sans jamais passer par le second — je l'avais d'abord
  posée au mauvais endroit, et `/api/pos/catalog` livrait tout le catalogue
  d'un salon suspendu. Trouvé en testant la suspension pour de vrai.
- **La lecture seule de « voir comme le salon » est garantie côté serveur**,
  dans `requirePermission`, via `estEcriture()`. Masquer les boutons ne
  protège de rien. `estEcriture` **refuse par défaut** : une permission
  ajoutée demain sera bloquée sans que personne ait à y penser.
- **« Fermer les sessions » n'est pas instantané.** Un JWT est sans état : on
  ne peut pas le rappeler, seulement refuser de l'honorer. `sessionsRevokedAt`
  est comparé au `iat` du jeton dans le callback `jwt`, **dans la requête qui
  lit déjà le rôle** — donc sans lecture supplémentaire. L'effet s'applique au
  prochain cycle de rafraîchissement, et le message de l'interface le dit.

Une suspension **conserve toutes les données** : elle est réversible, et un
salon qui régularise doit retrouver son historique intact.

### 27. Vue d'ensemble : deux signaux, jamais confondus

`/superadmin` répond à deux questions dans cet ordre : « où en est-on ? » et
« qui faut-il rappeler aujourd'hui ? ». La seconde est la plus utile au
lancement.

**« Actif » et « à rappeler » sont indépendants, et c'est voulu.** Un salon
dont l'équipe se connecte chaque matin est **actif**, mais s'il n'a pas
encaissé depuis 14 jours il reste **à rappeler** — il ouvre l'application sans
s'en servir, ce qui est précisément le signal à attraper. Les fusionner
masquerait le problème.

**« Jamais encaissé » et « devenu inactif » sont disjoints.** Un salon qui
n'a jamais vendu n'est pas un salon qui a décroché : ce sont deux problèmes et
deux conversations téléphoniques différentes. Le code ne compte jamais le même
salon dans les deux, et un test le verrouille.

**L'ordre de la liste d'appels est le produit.** Les « jamais encaissé » les
plus **récents** d'abord : un salon inscrit il y a trois jours se rattrape
d'un appel, celui d'il y a six mois beaucoup moins. Trier à l'envers mettrait
les causes perdues en tête de liste.

Un salon **suspendu n'apparaît pas** dans les rappels : son silence est notre
décision, pas son abandon.

Le seuil est de **14 jours** ([vue-ensemble.ts](src/lib/vue-ensemble.ts)) :
sept déclencheraient de fausses alertes à chaque congé. L'agrégation réutilise
`signesDeVieParSalon` — deux agrégats pour tous les salons d'un coup, pas une
requête par salon.

### 28. Catégories de services : le champ existait déjà

La grille de la caisse se filtre par catégorie — Coiffure, Esthétique,
Onglerie, Massage, Parfumerie, Autre — au moyen de **`Offer.category`, qui
existait déjà** et que les salons remplissaient depuis le début.

**La leçon vaut plus que la fonctionnalité** : j'avais d'abord créé une table
`ServiceCategory` et une page `/pos/categories` en parallèle, sans voir que le
tiroir de modification d'un service ([service-edit-drawer.tsx](src/components/pos/service-edit-drawer.tsx))
affichait déjà un sélecteur « Catégorie ». **Chercher le champ avant d'en
créer un** — `grep "CATÉGORIE"` sur les composants aurait suffi.

Le champ est désormais aux **trois** endroits : le tiroir de modification, le
formulaire d'ajout rapide de `/pos/services`, et les onglets de la grille.
La liste des six libellés est dupliquée dans ces trois fichiers : les croiser
par un import partagé coûterait plus que les six lignes ne valent.

**Trois règles :**

- **Les onglets ne montrent que les catégories RÉELLEMENT présentes** dans le
  catalogue : un salon de coiffure ne doit pas voir un onglet « Parfumerie »
  vide.
- **La barre n'apparaît qu'à partir de deux catégories.** Avec une seule,
  « Toutes » et l'onglet unique montreraient la même chose, et la barre
  volerait de la place à la grille.
- **Le filtre ne porte QUE sur les services.** Les produits ont leur propre
  classement, et les faire disparaître quand on clique sur « Coiffure »
  surprendrait une caissière qui cherche un shampoing.

Un ajout rapide prend **« Coiffure » par défaut** : la majorité des salons
tunisiens sont des salons de coiffure, et un défaut juste la plupart du temps
évite une sélection à chaque ligne.

**La grille complète de la caisse est mise en cache 60 s** côté serveur
(`FREQUENTLY_USED_CACHE`) : un service créé n'apparaît dans les onglets
qu'après expiration. Ce n'est pas un bug.

### 29. L'API Conversions de Meta est liée à `/confidentialite`

Un **seul** évènement part chez Meta : la création d'un compte salon
(`CompleteRegistration`), envoyée **côté serveur** depuis
[src/app/api/pos/signup/route.ts](src/app/api/pos/signup/route.ts). Il n'y a
**aucun pixel ni cookie publicitaire** dans les pages — c'est précisément ce
qui permet à la politique de confidentialité de rester vraie.

Deux fichiers, séparés exprès :

- [src/lib/meta-conversions.ts](src/lib/meta-conversions.ts) — décisions pures
  (normaliser, hacher, omettre), **aucun réseau**, donc 20 tests sans mock
  HTTP.
- [src/lib/meta-conversions-envoi.ts](src/lib/meta-conversions-envoi.ts) — le
  `fetch`, et rien d'autre.

**Ce qu'il ne faut pas défaire :**

- **Inerte sans `META_PIXEL_ID` + `META_CONVERSIONS_TOKEN`.** Rien ne sort en
  local ni avant le lancement des publicités.
- **L'e-mail et le téléphone sont hachés en SHA-256**, après mise en
  minuscules et retrait des espaces. Sans cette normalisation, le hachage ne
  correspond à rien chez Meta et l'attribution échoue **en silence** : aucune
  erreur, juste une conversion jamais comptée. Un test verrouille la valeur de
  référence.
- **`event_time` en SECONDES**, pas en millisecondes (sinon l'évènement est
  daté de l'an 56000 et rejeté).
- **`event_id` = identifiant du salon**, pour que Meta déduplique si un pixel
  navigateur était ajouté un jour.
- **Pas de `await` dans la route.** La réponse porte le PIN du propriétaire,
  affiché une seule fois ; elle ne doit pas attendre les serveurs de Facebook.
  Toute erreur est avalée à l'intérieur, comme `enregistrerEvenement`.

**La règle qui compte** : cette intégration et
[src/app/confidentialite/page.tsx](src/app/confidentialite/page.tsx) doivent
rester synchronisées. La page décrit noir sur blanc *un seul* évènement, *aucune
donnée de cliente*, *aucune donnée de caisse*. Ajouter un évènement (une vente,
une connexion) rend cette page **fausse** — et une politique fausse est pire
que pas de politique, c'est exactement le risque de restriction publicitaire
que cette page sert à écarter. Mettez la page à jour **avant** la mise en
production, pas après.

### 30. L'espace superadmin affiche les coordonnées en entier

La recherche et la fiche masquaient le téléphone (`••• 3456`) et l'e-mail
(`s***@gmail.com`). **Ce masquage a été retiré** (octobre 2026) : cet espace
sert aussi à **rappeler** les salons, et un numéro tronqué est inutilisable
pour appeler. Recopier à la main ce qu'on vient de lire n'ajoutait aucune
sécurité — la donnée était déjà à l'écran.

Ce qui protège l'accès est ailleurs, et n'a pas bougé : rôle SUPERADMIN
disjoint d'ADMIN, TOTP de moins de 30 min, et **journalisation de chaque
consultation de fiche**. `masquerEmail`/`masquerTelephone` sont conservées
dans [support-salon.ts](src/lib/support-salon.ts) au cas où un profil moins
privilégié verrait ces écrans un jour. **Ne pas confondre avec la fonction
homonyme de `/api/salon-pin/resolve`** : celle-là répond à un appelant
**anonyme** et doit absolument rester.

**Trois causes derrière « tout est coupé ou inconnu », et une seule était un
bug d'affichage :**

| Cause | Exemple | Correctif |
|---|---|---|
| Masquage volontaire | `••• 3456` | retiré |
| Champ jamais affiché | `address`, `vatRegistered`, `demo`, UTM complets | ajouté |
| Donnée réellement absente | ville, matricule, nom du gérant | « Non renseigné » + taux |

**L'inscription ne collecte que le nom du salon, le téléphone et l'e-mail.**
Ville, gouvernorat, adresse, matricule fiscal et nom du gérant restent donc
vides jusqu'à ce que le salon complète son profil. **Un champ vide est la
norme au départ, pas une anomalie** — d'où « Non renseigné » plutôt qu'un
tiret muet, et un **taux de complétion** qui nomme ce qui manque : c'est un
motif d'appel concret, ce qu'un « — » n'était pas.

Les décisions vivent dans
[profil-salon-complet.ts](src/lib/profil-salon-complet.ts) (pur, 20 tests).

**Le piège, trouvé en simulant trois états réels de salon :**
`completionProfil` et `formaterTelephone` **se contredisaient à l'écran** —
la fiche affichait « 123 » en face de « Téléphone » pendant que la bannière
annonçait le téléphone comme manquant. Les deux appliquent maintenant la même
règle (8 chiffres minimum, `walk-in-…` refusé), et **un test de cohérence
compare leurs verdicts** sur une série de numéros. Si vous ajoutez une règle
à l'une, l'autre doit suivre — le test échouera sinon.

`CHAMPS_PROFIL` est volontairement **restreint** à ce qui sert au support et à
la facturation. Y ajouter `description`, `logo` ou les photos ferait afficher
« 50 % » à un salon parfaitement exploitable, et l'indicateur perdrait son
sens.

Le bouton **copier** ([copiable.tsx](src/app/superadmin/salons/copiable.tsx))
existe parce qu'on consulte ces fiches **en appelant un salon, depuis un
téléphone**, où sélectionner du texte au doigt est pénible. Il copie la valeur
brute (numéro sans espaces), pas le texte formaté. `navigator.clipboard`
échoue hors HTTPS : l'échec est **muet**, la valeur restant sélectionnable à
la main.

**La liste de résultats est une liste de cartes, pas un rang d'une ligne** :
les coordonnées complètes ne tenaient pas sur une ligne de téléphone. Les
liens `tel:`/`mailto:` et le bouton copier sont **hors** du `<Link>` vers la
fiche — imbriqués dedans, ils auraient été inatteignables.

### 31. Offre gratuite + Premium : un seul calcul du plan

La caisse est gratuite pour toujours ; **fidélité, équipe au-delà d'une
employée et commissions** passent en Premium (39 DT/mois), après **un seul
mois offert, compté depuis la première vente**. Le détail (quatre états,
limite d'équipe, pause de la fidélité) est dans la section « Offre gratuite
et Premium » de [CONTEXT.md](CONTEXT.md).

Quatre règles à ne pas défaire :

- **Le plan se calcule en un seul endroit** : `calculerPlan` (pur, testé) et
  `getPlan`/`hasFeature`. Aucune route ne relit `SalonSubscription` à la main.
- **Chaque refus est serveur** : 403 `PREMIUM_REQUIS`, ou 422 pour un paiement
  par points. L'interface grise ; l'API refuse.
- **On met en pause, on ne détruit pas** : employées (`suspendueParPlanAt`),
  portefeuilles et commissions restent en base. Le calcul des commissions
  continue même en gratuit.
- **Un seul mois par salon, depuis la première vente** : une ligne
  `PREMIUM` manquante est créée à partir de la plus ancienne vente, jamais de
  « maintenant ». Un salon qui vendait déjà avant le lancement a eu son mois —
  lui en redonner un a été explicitement refusé.

### 32. Le cockpit d'appels : observer sans jamais gêner

`/superadmin/appels` est l'écran d'une session de téléphone : l'entonnoir en
haut, la file à gauche, la fiche et le compte rendu à droite. Tout passe par
l'URL (`?jours=&marche=&onglet=&salon=`) — un état client aurait tout perdu à
chaque `router.refresh()` après un compte rendu.

**`EvenementSalon` n'est PAS `CampaignEvent`, et ne doit jamais fusionner avec
elle.** `CampaignEvent` compte des **visiteurs anonymes** pour décider où va le
budget publicitaire ; y verser l'activité de salons déjà inscrits gonflerait
l'entonnoir avec des gens qui ont déjà converti, et ferait couper une campagne
qui fonctionne. Les deux répondent à deux questions distinctes : « d'où
viennent les inscriptions » et « où **ce** salon bute ».

**Trois règles que l'instrumentation ne doit jamais perdre :**

- **Un évènement ne peut jamais faire échouer l'action qu'il décrit.** Erreurs
  avalées, `void` sur tous les chemins critiques, aucune lecture préalable —
  sauf la déduplication des visites d'écran, qui n'est jamais sur le chemin
  d'une vente. Une connexion ou un encaissement ne tombe pas parce que la
  table d'observation est indisponible.
- **Jamais de mot de passe, de PIN ni d'e-mail saisi.** On enregistre **qu'un**
  échec a eu lieu, jamais avec quoi. Un échec de connexion n'est gardé que si
  le compte **existe et tient un salon** — sinon la table deviendrait un
  inventaire des adresses tapées par des robots.
- **Le navigateur ne déclare que le TYPE.** Le salon et l'employée viennent de
  la session, jamais du corps de la requête : sinon n'importe qui fabriquerait
  l'activité d'un autre salon. Même parti pris que `/api/suivi/evenement`.

**L'abandon de panier se CALCULE, il ne se capte pas.** `beforeunload` ne part
pas sur iOS ni quand une tablette se met en veille : un abandon mesuré une fois
sur trois est pire qu'un abandon calculé, parce qu'on bâtirait une conversation
téléphonique sur un chiffre faux. On déduit donc de ce qu'on sait de source
sûre — écran de paiement ouvert, aucune vente dans les 15 minutes. Une
ouverture **trop récente n'est jamais comptée**, sinon tout encaissement observé
en direct serait signalé comme un abandon.

**Les quatre décisions vivent dans [cockpit-appels.ts](src/lib/cockpit-appels.ts)
(pur, 45 tests)**, et ce fichier **ne redéfinit rien** : « actif » vient de
`estActif`, le seuil de `SEUIL_INACTIF_JOURS`, les étapes de `etapesDemarrage`,
le profil de `completionProfil`. Les redire les ferait diverger, et deux écrans
du superadmin donneraient deux réponses sur le même salon.

- **Les horaires comptent dans « Profil prêt ».** `etapesDemarrage` rend trois
  étapes (profil, service, horaires) pour deux marches : sans horaires aucun
  créneau n'est généré, donc un profil sans horaires n'est pas prêt.
- **Un salon est rangé à la PREMIÈRE marche qu'il n'a pas franchie**, jamais à
  plusieurs : sinon la file serait pleine de doublons. Un test le verrouille.
- **À égalité, la plus grosse perte est la marche la plus précoce** — la
  débloquer libère aussi tout ce qui est en aval.
- **L'ordre de la file est le produit** : alerte de sécurité d'abord (une
  employée bloquée ne peut pas encaisser *maintenant*), puis les « jamais
  encaissé » les plus **récents** (règle de la section 27), puis les plus
  proches de la première vente. Les suspendus sont exclus — leur silence est
  notre décision.
- **Pas de score pour un suspendu** (`null`, pas `0`) : lui donner 10/100
  laisserait croire à un client en perdition alors qu'on a coupé l'accès
  nous-mêmes. Les 60 points des marches se comptent sur les **six**
  franchissables, « Inscrits » exclue — sinon un salon qui n'a rien fait
  obtiendrait déjà des points pour exister.

**`questionsAPoser` vouvoie, parce que ces phrases sont DITES.** Au plus
quatre, chacune avec son « parce que », et elles **nomment** ce qui manque :
« il vous manque l'adresse et le matricule » est un motif d'appel, « votre
profil est incomplet » n'en est pas un. Un test interdit le tutoiement.

**Aucune requête par salon** : `donneesCockpit` agrège tous les salons en une
poignée de `groupBy`, sur le modèle de `signesDeVieParSalon`, puis assemble en
mémoire.

**Les trois champs de `SupportNote` sont optionnels**, et le resteront : une
note sans `resultat` n'est pas cassée, elle est antérieure au cockpit.
« À rappeler » **sans date** est refusé — une promesse de rappel sans date ne
ressort dans aucune liste. Une date **passée** l'est aussi : elle viendrait
d'une faute de frappe sur l'année et mettrait le salon en tête des rappels pour
toujours.

**`/confidentialite` décrit ce suivi** (section 23) : l'omettre aurait rendu la
page fausse. Si vous ajoutez un évènement, la page change avec.

**La purge est manuelle et inspecte par défaut** :
`npx tsx scripts/purger-evenements.ts --apply` efface les évènements de plus
de **90 jours** (`RETENTION_JOURS`). Quatre-vingt-dix et non trente : le
cockpit interroge au plus 90 jours d'inscription, et un salon saisonnier doit
pouvoir être comparé à sa propre période creuse. Suppression **par lots de
1000** — un `deleteMany` global tiendrait un verrou long pendant que la
production écrit dans la table.

**`SuperadminAuditLog` ne se purge PAS** : c'est le journal des interventions
humaines, il doit survivre à la fermeture du salon concerné.


### 33. Les polices sont dans le dépôt : le build ne dépend plus de Google

`next/font/google` téléchargeait les polices **à chaque build**. Deux
déploiements sont tombés sur cette seule étape — Playfair en octobre, Archivo
le 12/11/2026 — avec *« Module not found: Can't resolve
'@vercel/turbopack-next/internal/font/google/font' »*, alors que le code était
sain et que la CI passait.

**Un premier diagnostic était faux** : on avait accusé le cache `.next` du
serveur. Le correctif (`rm -rf .next` dans `deploy.sh`) n'a jamais été
fusionné, et une dizaine de déploiements ont pourtant réussi entre les deux
pannes. Un cache corrompu aurait fait échouer **tous** les builds suivants ;
une panne qui va et vient désigne le **réseau**. Vérifié en local : avec Google
injoignable, le build échoue ; avec les polices dans le dépôt, il passe.

Les sept fichiers de [src/app/fonts/](src/app/fonts/) sont **exactement** ceux
que Google servait (sous-ensemble latin, celui que `subsets: ["latin"]`
préchargeait) : le rendu ne change pas. Quatre polices sont **variables** (un
fichier pour toutes les graisses) ; IBM Plex Mono a un fichier par graisse.
Sources et licences (SIL OFL 1.1) dans `src/app/fonts/LISEZMOI.md`.

**Trois règles :**

- **Ne pas revenir à `next/font/google`.** Pour une nouvelle police ou
  graisse : télécharger le `.woff2` latin, le déposer dans `src/app/fonts/`,
  le déclarer avec `next/font/local`.
- **Playfair garde `adjustFontFallback: "Times New Roman"`** : police à
  empattements, sa police de secours ajustée doit en être une aussi.
  `next/font/google` le décidait seul, `next/font/local` prend Arial par défaut.
- Les caractères hors du sous-ensemble latin (rares : `ğ`, `ł`, vietnamien)
  s'affichent dans la police de secours. Le français et l'arabe ne sont pas
  concernés — l'arabe passe par Noto Kufi, chargée côté navigateur.

### 34. Crédits clientes : vendu n'est pas encaissé

« Payer plus tard » laisse une cliente repartir en payant une partie, ou rien ;
le reste devient un crédit sur la vente (`Sale.status = CREDIT`,
`Sale.amountDue`). Page `/pos/credits`, calculs purs dans
[credit.ts](src/lib/credit.ts) (tests), rappel `wa.me` dans
[whatsapp-credit.ts](src/lib/whatsapp-credit.ts).

**Deux lectures de l'argent, à ne jamais confondre :**

- **Vendu** (chiffre d'affaires, commissions, historique cliente) : une vente
  CREDIT compte **en entier**. La liste des statuts vendus est **unique** :
  `STATUTS_VENTE_REALISEE` dans [statut-vente.ts](src/lib/statut-vente.ts).
  Elle était recopiée dans dix-sept requêtes ; oublier CREDIT dans une seule
  faisait disparaître la vente du chiffre d'affaires de cet écran, sa
  réservation automatique étant écartée parce qu'elle porte une vente. Le
  rapport Z et la marge produit ne comptaient que `PAID` : ils passent par
  `STATUTS_VENTE_PAYEE_OU_CREDIT` et gardent ce comportement.
- **Encaissé** (tiroir, rapport Z) : on lit les `Payment`, à leur date et leur
  tiroir. Un versement de crédit (`isCreditSettlement`) reçu aujourd'hui compte
  dans la caisse d'aujourd'hui. Il est exclu du recalcul des pourboires du
  tiroir, sinon le pourboire de sa vente serait compté deux fois.

**Règles serveur** (dans `pos-sale-create.ts`, la tuile grisée ne protège de
rien) : cliente obligatoire, permission `pos.credit` (pas la styliste), refus
hors ligne (la synchronisation le rend en `conflict`), pas de points en
paiement, pas de pourboire, payé aujourd'hui strictement sous le total.

**Fidélité** : aucun point à la création ; ils sont gagnés au passage à PAID,
au règlement complet (`applySaleEarnings`, idempotent). Rien à reprendre si la
cliente ne revient pas.

**Concurrence** : le règlement et l'effacement mettent chaque vente à jour
**à condition** que `amountDue` n'ait pas bougé depuis la lecture ; sinon toute
la transaction est annulée (409). Deux tablettes ne soldent pas deux fois le
même crédit.

**Effacer la dette** (`pos.void`, motif obligatoire) : `amountDue` passe à 0,
la vente **reste CREDIT** (toujours vendue). `detteEffacee*` sont la seule
trace — le salon n'a pas de journal d'actions — et `detteEffaceeMontant` fige
le montant abandonné, que l'analytique affiche (« Dettes effacées »).

Une vente CREDIT ne se **rembourse pas** (409). `Booking.paymentStatus` n'est
pas touché, voir note 11. Le reçu de règlement s'imprime **sur demande**, pas
automatiquement : la plupart des salons n'ont pas d'imprimante au comptoir.

### 35. Promos WhatsApp : la base est la file, le jeton ne sort jamais

`/pos/promos` envoie une offre aux clientes d'un salon via l'**API officielle
WhatsApp Cloud**. Pas-à-pas fondateurs : [docs/whatsapp-cloud.md](docs/whatsapp-cloud.md).
Décisions pures dans [promos.ts](src/lib/promos.ts), canal remplaçable dans
[src/lib/canal-promo/](src/lib/canal-promo/), moteur dans
[promos-moteur.ts](src/lib/promos-moteur.ts).

**Le modèle Meta** : `Aslema {{1}} ! 3andna promo jdida lik :` / `{{2}}` /
texte de fin **propre au salon** (`ConnexionWhatsapp.texteFinModele`, recopié
à l'identique, sert à l'aperçu). Meta refuse un modèle qui finit par une
variable (2388299) ou en a trop pour son texte (2388293). Prénom absent →
« 3zizti » : une variable vide n'est pas documentée.

**Aucun envoi dans une requête HTTP.** `POST /api/pos/promos` crée la campagne
et ses destinataires `EN_ATTENTE`, puis lance un passage via `after()`. Le
cron (`scripts/deploy/promos-tick.sh`, chaque minute) appelle
`/api/internal/promos/tick` avec `CRON_SECRET`. **Le cron s'installe à la
main** sur un serveur existant (runbook) : `deploy.sh` n'y touche pas.

**Jamais deux envois au même destinataire** : la réservation est UNE requête
`UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)` qui passe 60 lignes
en `RESERVE`. L'envoi se fait hors transaction. Un bail de 5 min relâche les
lignes d'un passage mort ; revers assumé, un message parti juste avant un
plantage peut repartir une fois.

**Sans connexion Meta, envoi par liens `wa.me`** (13/11/2026), comme le
message de fidélité : `modePromos` rend `LIEN` pour tout salon non connecté
(brouillon et suspendue compris). La campagne est créée `EN_COURS`, canal
`LIEN`, et la gérante la déroule cliente par cliente
([file-envoi-lien.tsx](src/components/pos/file-envoi-lien.tsx), route
`/api/pos/promos/[id]/lien`). **Le moteur ne réserve jamais une campagne
`LIEN`** (filtre dans la requête SQL) : il passerait ses destinataires en
échec faute de canal. « Envoyé » y veut dire « WhatsApp ouvert » — on ne peut
pas savoir si elle a appuyé sur Envoyer. Pas de bouton « Ne plus recevoir »
hors API : le message finit par « Répondez STOP », la gérante décoche la
fiche. Le clic passe par un vrai `<a target="_blank">`, jamais un
`window.open` après `await` (bloqué comme popup).

**Le message par liens est modifiable en entier** (« ✎ Modifier le message »
sur l'aperçu) : `{prenom}` et `{offre}` remplacés, retours à la ligne gardés.
`validerMessageLien` exige `{offre}` et « STOP » — sans ce dernier,
`/confidentialite` mentirait. Figé sur la campagne (`messageLien`), retenu
pour la suivante (`ProviderProfile.modelePromoLien`). Avec l'API, seul `{{2}}`
reste modifiable : le reste est le modèle approuvé par Meta.

**La simulation est réservée aux salons de démonstration**
(`ProviderProfile.demo`, même critère que le Premium sans échéance) :
`modePromos` dans `promos.ts`, testé. `PROMOS_SIMULATION=1` ne suffit pas —
un vrai salon croirait avoir envoyé une promo partie chez personne.

**Le canal de la campagne fait foi** : une campagne `SIMULATION` ne part
jamais en réel, une campagne `WHATSAPP` exige une connexion `ACTIVE` à chaque
passage (sinon ses destinataires passent en échec).

**Le jeton** est chiffré AES-256-GCM (`CLE_CHIFFREMENT_SECRETS`), n'est jamais
sélectionné pour une page, jamais renvoyé, jamais journalisé (le journal
superadmin note `jetonModifie: true/false`). Perdre la clé = ressaisir tous les
jetons.

**Webhook** : signature HMAC vérifiée sur le corps **brut** avant tout
`JSON.parse`, comparaisons à temps constant. Statuts qui n'avancent que vers
l'avant (Meta renvoie et désordonne pendant 36 h). « Ne plus recevoir », STOP
et l'erreur **131050** passent la cliente en `promosAcceptees = false`, chez
**ce** salon seulement.

**Erreurs** : la liste des codes définitifs est commentée dans `promos.ts`,
source officielle Meta. 131048 (anti-spam) et 131064 sont classés définitifs :
les réessayer dégrade la note de qualité du numéro.

**`/confidentialite` décrit ce qui part chez Meta** (téléphone, prénom, offre).
La promesse « aucune donnée de vos clientes chez Meta » est restreinte à la
mesure des publicités. Tout nouvel envoi de données change cette page avant
la mise en production (§23, §29).

### 36. Ventes et Tiroir ne font qu'un écran

L'entrée « Tiroir » a quitté le rail : `/pos/sales` porte en haut l'état
**actuel** du tiroir (bandeau), dessous une **seule liste** où se mêlent
ventes et mouvements, chacun avec son **effet tiroir**. `/pos/cash-drawer`
redirige vers `/pos/sales` ; les pages de session, le rapport Z, le PDF et
l'historique (`/pos/cash-drawer/historique`) restent.

**La règle qui compte : la somme des effets d'une session égale
`expectedCash`, au millime.** [journal-caisse.ts](src/lib/journal-caisse.ts)
ne redéfinit rien, il reprend les filtres de `computeSummary` :

- paiement : `CASH` + `cashDrawerSessionId` non nul, **quel que soit le statut
  de la vente** (une vente annulée garde donc son effet : `computeSummary` le
  compte aussi) ;
- remboursement espèces : rattaché par la **fenêtre horaire** de la session,
  pas par un lien — tiroir fermé, effet nul ;
- dépense : par sa session.

Le test d'invariant compare le journal à un **miroir** des trois `where` de
`computeSummary` (la fonction lit Prisma). **Si `computeSummary` change, le
miroir et `journal-caisse.ts` changent avec**, sinon l'écran mentirait à la
caissière au moment où elle compte.

Trois points à ne pas défaire :

- **Un seul appel pour l'état du tiroir** : `DrawerStateProvider`
  ([drawer-state.tsx](src/components/pos/drawer-state.tsx)), dans le layout,
  sert la barre du haut, le point vert du rail et le bandeau. Après un geste
  (ouvrir, sortie, clôturer), `refresh()` met les trois à jour.
- **Sans `pos.cash_drawer`, `/api/pos/journal` ne renvoie aucune donnée de
  tiroir** (`sansTiroir` : ni mouvements, ni effets, ni sessions). Le tri est
  côté serveur.
- **Une seule entrée active dans le rail** : `hrefActif`
  ([rail-actif.ts](src/lib/rail-actif.ts)) garde le préfixe le plus long.
  L'ancien calcul rendait « Caisse » (`/pos`) active sur toutes les pages.

Les fenêtres d'ouverture et de clôture vivent dans
[drawer-modals.tsx](src/components/pos/drawer-modals.tsx), partagées par la
barre du haut et le bandeau. La clôture se termine sur « Imprimer le rapport Z ».

---

## Repo layout

```
prisma/
├── schema.prisma          # source of truth for the DB
├── migrations/            # numbered SQL migrations (committed)
└── seed.ts                # demo data — `npm run db:seed`

src/
├── app/
│   ├── (auth)/            # login, register, verification (route group)
│   ├── (dashboard)/       # cliente / prestataire / influenceuse / admin (shared layout)
│   ├── api/               # all backend route handlers
│   ├── offre/[id]/        # public offer page + inline booking
│   ├── salon/[id]/        # public salon page (multi-service cart)
│   ├── offres/            # public offers list
│   ├── forgot-password/   # password reset request
│   ├── reset-password/    # password reset confirm
│   ├── icon.svg           # favicon (charcoal square, gold S)
│   ├── globals.css        # full design system
│   ├── layout.tsx         # root layout, metadata
│   ├── page.tsx           # homepage
│   ├── robots.ts
│   └── sitemap.ts
│
├── components/
│   ├── logo.tsx
│   ├── uploaded-image.tsx       # ← MUST use this for /uploads/ photos
│   ├── home-nav.tsx, bottom-nav.tsx, nav-account.tsx
│   ├── booking-calendar.tsx, multi-service-calendar.tsx
│   ├── opening-hours-editor.tsx
│   ├── image-upload.tsx         # has onUploadingChange — use it
│   ├── greeting.tsx, promo-banner.tsx
│   └── providers.tsx            # NextAuth SessionProvider
│
├── lib/
│   ├── auth.ts            # NextAuth config (JWT, role refresh)
│   ├── prisma.ts          # singleton client
│   ├── mail.ts            # all transactional email templates
│   ├── opening-hours.ts   # OpeningHours JSON type + slot helpers
│   └── slots.ts           # auto slot regeneration
│
├── generated/prisma/      # generated Prisma client (COMMITTED)
└── middleware.ts          # role-based route protection

scripts/
├── deploy/
│   ├── setup-server.sh    # one-shot bootstrap (Node, Postgres, Nginx, certbot, UFW)
│   ├── deploy.sh          # invoked by GitHub Actions on each push
│   └── README.md          # deploy runbook
├── create-admin.ts        # one-shot admin user creation
└── force-complete.ts

.github/workflows/
└── deploy.yml             # SSH deploy on push to main

ecosystem.config.js        # PM2 config
next.config.ts             # localPatterns: /uploads/**, /images/**
prisma.config.ts
CONTEXT.md                 # human-oriented narrative
AGENTS.md                  # short note: read Next.js 16 docs first
CLAUDE.md                  # this file
```

---

## Production setup

- **Server**: Amazon Lightsail Ubuntu 22.04, public IP `3.127.102.192`
- **App dir**: `/home/ubuntu/salonista`
- **Domain**: `salonista.tn` (Cloudflare DNS-only mode for Let's Encrypt)
- **DB**: local Postgres `salonista_prod`, user `salonista`
- **Process**: PM2, app name `salonista`, port 3000, single fork instance
- **Reverse proxy**: Nginx `/etc/nginx/sites-enabled/salonista.tn` — three `location` blocks (`/`, `/uploads/`, `/_next/static`)
- **SMTP**: Gmail App Password (16 chars, no spaces) in `SMTP_PASS`
- **Swap**: 2 GB swapfile required — `next build` OOMs on Lightsail's 1 GB RAM without it
- **File permissions**: `/home/ubuntu` needs `o+x` so Nginx (`www-data`) can traverse into `public/uploads/`

### Required server `.env`

```
DATABASE_URL=postgresql://salonista:...@localhost:5432/salonista_prod?schema=public
NEXTAUTH_URL=https://salonista.tn
NEXTAUTH_SECRET=<long random string>
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=...@gmail.com
SMTP_PASS=<16-char Gmail App Password>
SMTP_FROM=Salonista <noreply@salonista.tn>
REQUIRE_EMAIL_VERIFICATION=true
```

**Optionnelles — mesure des publicites Meta.** Sans elles, l'API Conversions
reste **inerte** : aucun appel ne sort. C'est l'etat attendu en local.

```
META_PIXEL_ID=<identifiant du jeu de donnees, Gestionnaire d'evenements>
META_CONVERSIONS_TOKEN=<jeton d'acces du jeu de donnees — SECRET>
META_TEST_EVENT_CODE=<optionnel, le temps de verifier l'installation>
```

**Coordonnees de paiement du Premium**, affichees sur `/pos/premium`. Une
valeur absente masque sa ligne ; aucune n'est ecrite dans le code. Prefixe
`NEXT_PUBLIC_` : la valeur est figee **au build**, donc a poser avant le
deploiement.

```
NEXT_PUBLIC_SALONISTA_WHATSAPP=<numero au format international, ex. 216XXXXXXXX>
NEXT_PUBLIC_SALONISTA_RIB=<RIB du compte qui recoit les virements>
NEXT_PUBLIC_SALONISTA_RIB_TITULAIRE=<titulaire du compte>
NEXT_PUBLIC_SALONISTA_D17=<numero D17>
```

Le jeton vaut un acces en ecriture a votre compte publicitaire : il ne va que
dans le `.env` du serveur, **jamais** dans le depot ni dans une variable
`NEXT_PUBLIC_*`. `META_TEST_EVENT_CODE` fait apparaitre l'evenement en direct
dans le Gestionnaire **sans** qu'il compte dans les statistiques — a retirer
une fois la verification faite, sinon les vraies inscriptions ne comptent plus.

### Deploy pipeline

[.github/workflows/deploy.yml](.github/workflows/deploy.yml) SSHes into the server on every push to `main` and:

1. `git fetch && git reset --hard origin/main` (pulls **before** invoking the script — avoids stale-script self-modify bugs)
2. Runs `bash ./scripts/deploy/deploy.sh` which does: `npm install` → `prisma migrate deploy` → `prisma generate` → `npm run build` → `pm2 reload ecosystem.config.js --update-env`

We use `npm install` (not `npm ci`) because npm 10 occasionally fails ci-mode on transient peer-dep mismatches (e.g., `preact` via `@auth/core`).

---

## Recurring gotchas

- **Hard-refresh after deploy.** PM2 caches the optimizer; a single failed image sticks. `pm2 restart salonista` clears it.
- **Cloudflare proxy must stay OFF.** Cloudflare's origin certificate breaks Let's Encrypt validation. DNS-only / grey cloud.
- **Don't forget `prisma generate`** after schema edits — even if migrations apply, the TS client won't see new fields.
- **`useSearchParams()` needs `<Suspense>`** in Next.js 16 — wrap login/register/verification/payment/reservation pages.
- **`Image` `sizes` is required** with `fill`.
- **`localPatterns`** must include any new public path that goes through the optimizer.

---

## Useful one-liners

```bash
# Inspect newest offers + their photo counts
sudo -u postgres psql salonista_prod -c \
  "SELECT id, title, array_length(photos, 1) AS photo_count, photos FROM \"Offer\" ORDER BY \"createdAt\" DESC LIMIT 5;"

# List newest uploads
ls -la /home/ubuntu/salonista/public/uploads/ | tail -10

# Tail live PM2 logs
pm2 logs salonista --lines 50

# Restart app (kills cached optimizer)
pm2 restart salonista

# Re-run a single migration manually
sudo -u postgres psql salonista_prod < prisma/migrations/<timestamp>_<name>/migration.sql

# Create an admin
npx tsx scripts/create-admin.ts
```

### Local dev

```powershell
# install
npm install

# dev (Turbopack)
npm run dev

# Prisma
npm run db:generate   # generate client (currently broken locally — see hard rule #7)
npm run db:push       # push schema without migration (dev only)
npm run db:seed       # seed demo data
npm run db:studio     # open Prisma Studio

# lint
npm run lint
```

---

## Open work / known limitations

- ~~Local `npx prisma generate` fails~~ — resolved 2026-08-12 by reinstalling `node_modules`.
- Image optimizer is bypassed for `/uploads/` — we lose webp/avif/srcset for user photos. OK for now; revisit if photo bandwidth becomes an issue.
- No CDN in front of `/uploads/` yet. Nginx 7-day caching handles it.
- **Le règlement se fait au salon** — Salonista n'encaisse pas. Aucun PSP n'est
  intégré ; le drapeau `PAIEMENT_EN_LIGNE_ACTIF` dans
  [src/lib/booking-state.ts](src/lib/booking-state.ts) isole ce qu'il faudra
  rallumer le jour où un prestataire tunisien (Paymee, Konnect, Flouci,
  ClicToPay) sera branché.
- Mobile app is not on the roadmap.

---

## POS launch readiness additions (2026-06-13)

### New schema fields/models

- `Offer.publishedToMarketplace` (Boolean, default false; backfilled true for existing rows)
- `Offer.originalPrice` is now nullable
- `ProviderProfile.onboardingDismissedAt` (DateTime?)
- `Product.costPrice` (Decimal?, nullable; new canonical cost source, `purchasePrice` deprecated)
- `StockMovement.unitCost` (Decimal?, snapshotted at PURCHASE time)
- `CashDrawerExpense` model + `ExpenseCategory` enum
- `Booking.qrVerifiedByEmployeeId` (set in earlier hardening pass)

### New routes

- `/pos/services` — quick-add table for POS-only services (perm `products.manage`)
- `/pos/bienvenue` — onboarding wizard for fresh OWNER providers
- `/pos/bienvenue/test-print` — auto-prints a test ticket
- `/pos/products/reception` — bulk stock reception with costed PURCHASE
- `/pos/cash-drawer/[id]/rapport` — Z report (server-aggregated, auto-prints)
- `/api/pos/drawer/expenses` (POST/GET), `/api/pos/drawer/expenses/[id]` (DELETE)
- `/api/pos/products/reception-bulk` (POST)
- `/api/pos/analytics/product-margin` (GET)

### Permission reuse

- `/pos/services` reuses `products.manage` (no new permission).
- Bulk reception uses `products.manage`; single-product stock keeps `inventory.edit`.
- Expense DELETE uses `pos.refund` (manager-level money operation).

### Shared print layout

- `src/components/pos/thermal/thermal-layout.tsx` — `<ThermalLayout>` + primitives (Header/Row/Total/Separator/Section/Footer). Single 80mm CSS source.
- Three consumers: receipt (`thermal/receipt-content.tsx`), test ticket (`thermal/test-ticket-content.tsx`), Z report (`thermal/z-report-content.tsx`).

### Deprecated

- `Product.purchasePrice` — not read in business logic; kept for migration safety. New cost flows write `costPrice`.

### Known follow-ups (not in this PR)

- FIFO/weighted-average inventory costing.
- ESC/POS direct printing via Web Bluetooth.
- `POST /api/pos/employees` (wizard step 4 currently shows a placeholder card).

---

## Contacts

- **Owner / dev**: alimieyaa@gmail.com
- **Server admin**: supervisor (Lightsail account holder; reach out for reboots / IP-level changes)
