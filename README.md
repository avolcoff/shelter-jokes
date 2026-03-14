# בדיחות מקלט · Shelter Jokes

> A real-time, offline-first Hebrew PWA for sharing jokes in Israeli bomb shelters.

When the siren sounds and everyone rushes to the מקלט, pull out your phone, open the app, and turn the wait into a comedy show. Write a joke, vote on your neighbors', see who's winning — all in real-time, even without internet.

---

## Features

| Feature | Detail |
|---|---|
| 📱 **Live shelter feed** | Jokes from your shelter appear instantly on everyone's screen |
| ✏️ **Write jokes** | Up to 140 characters — short and funny wins |
| ❤️ **Voting** | One upvote per device per joke; counts update in real-time |
| 🏆 **Leaderboard** | Top jokes by shelter → city → country |
| 📵 **Full offline support** | Works with zero internet; jokes queue and auto-sync when connectivity returns |
| 📲 **Installable PWA** | Add to home screen, runs like a native app with no app store |
| 🇮🇱 **Hebrew RTL** | Fully Hebrew interface with right-to-left layout |
| 🔒 **No registration** | Just pick a nickname and shelter name — that's it |

---

## Quick Start

### 1. Clone the repo

```bash
git clone https://github.com/YOUR_USERNAME/shelter-jokes.git
cd shelter-jokes
```

### 2. Set up Firebase (free, ~5 minutes)

1. Go to [console.firebase.google.com](https://console.firebase.google.com)
2. **Create project** (free Spark plan — no credit card needed)
3. In the project: **Firestore Database → Create database** (start in test mode)
4. Click the **`</>`** icon to add a web app; copy the config object
5. Edit `firebase-config.js` and paste your values

### 3. Deploy Firestore rules and indexes

```bash
npm install -g firebase-tools
firebase login
firebase init      # select Firestore + Hosting; point to this directory
firebase deploy
```

This deploys the security rules (`firestore.rules`) and the composite indexes (`firestore.indexes.json`) automatically.

### 4. Run locally

```bash
# Python
python3 -m http.server 8080

# Node
npx serve .
```

Open `http://localhost:8080`. **Must be served over HTTP/HTTPS** (not `file://`) for the service worker to register.

---

## Required Firestore Indexes

The leaderboard queries need composite indexes. They are defined in `firestore.indexes.json` and deployed with `firebase deploy`. If you skip the deploy step, you will see a link in the browser console pointing to the Firebase Console where you can create them manually.

| Fields |
|---|
| `shelterKey` ASC + `createdAt` DESC |
| `shelterKey` ASC + `voteCount` DESC |
| `city` ASC + `voteCount` DESC |
| `country` ASC + `voteCount` DESC |

---

## How Offline Works

The app uses **two layers** of offline support:

1. **Firebase Firestore offline persistence** (IndexedDB under the hood): all reads are cached, and all writes are queued and automatically flushed when connectivity returns. This is the primary mechanism.

2. **Service Worker app-shell cache**: caches `index.html`, CSS, JS, and fonts on first load. The app opens instantly even with no internet, and the Firebase SDK handles data sync.

3. **localStorage fallback**: if Firebase is not configured, jokes are saved directly to `localStorage` and displayed from there. They are uploaded to Firestore when Firebase is later configured and the app is online.

> **Shelters without any internet**: the app still loads (from SW cache) and lets users write jokes locally. Those jokes sync to the shared feed the moment any connectivity returns.

---

## Shelter Matching

People see each other's jokes by entering the **same shelter name** in the same **city**. The shelter key is normalised (lowercased, whitespace-collapsed) so minor spelling differences don't matter for matching.

Example: "מקלט רחוב הרצל 12", "מקלט הרצל 12", and "מקלט רחוב הרצל12" will all resolve to the same key if they share a city.

---

## Tech Stack

| Layer | Choice |
|---|---|
| Frontend | Vanilla HTML5, CSS3, JavaScript (ES2020) – zero dependencies |
| Realtime DB | Firebase Firestore (free Spark plan) |
| Offline | Firestore IndexedDB persistence + Service Worker cache |
| Location | Browser Geolocation API + OpenStreetMap Nominatim (free, no key) |
| Hosting | Firebase Hosting (free, SSL, CDN) |
| Font | Heebo (Google Fonts) with system Hebrew fallback |

---

## Firebase Free Tier Limits

| Metric | Limit | Notes |
|---|---|---|
| Firestore reads | 50,000 / day | ~5,000 users × 10 reads |
| Firestore writes | 20,000 / day | ~500 jokes + votes |
| Storage | 1 GB | ~100,000 jokes |
| Hosting bandwidth | 10 GB / month | Well above typical usage |

---

## Contributing

PRs and issues are welcome! This is a community project born out of a difficult situation. If you improve it, please share back.

---

## License

MIT License — see [LICENSE](LICENSE)

---

## See also

[README בעברית](README_HE.md)
