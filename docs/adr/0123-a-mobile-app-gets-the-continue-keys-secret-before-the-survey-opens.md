---
status: proposed
---

# A mobile app gets the continue key's secret before the survey opens

On a website, the server makes the key with the first save and the survey hands it to the script, which keeps it (ADR 0119). In a mobile app the survey runs in a WebView, and everything it tells SDK Core goes through the SDK. The released SDKs pass on only a few fixed messages: a response was created, with its ID; the survey finished; it closed. None of them can carry a key. Adding one means a release of all four SDKs, and every customer has to update and ship their app before Finish later works there.

But SDK Core and the survey itself come from the server, and what SDK Core gives the survey reaches it unchanged. So the key's secret part travels the other way. Before such a survey opens, SDK Core asks `survey-continuations` for the earlier answers, or for a new secret when there is nothing to continue. The survey sends the secret with the save that creates the response, and the server stores the hash of the key it makes with that response's ID. SDK Core hears the ID and puts the same key together. The rules of ADR 0119 stay: only the save that creates the response sets a key, and finishing ends it.

SDK Core keeps the key in the user's saved data on the device. An app restart keeps it, and a logout or another user ID removes it. The SDKs don't report later answers, so the app can't tell when the time is over. The server decides that, and the app only cleans up keys that are older than the longest time.

Restart ends the key from inside the survey, because the SDKs have no message for it. The next response uses the same secret with its own ID.

"When the browser closes" counts as off in an app. There is no browser, and an app that is swiped away or stopped by the system is not a decision the respondent made. The setting says so next to that choice.

## Considered Options

- **A new message in every SDK**: closest to the website, but Finish later would reach apps only as fast as customers update them.
- **Letting the survey keep the key in the WebView's own storage**: iOS and Android load the survey as a page without an address, which has no lasting storage.
- **The response ID as the proof**: SDK Core knows it already, but it travels in webhooks and exports (ADR 0119).
- **A secret made on the device**: SDK Core's engine has no secure random numbers on every platform.
- **Treating "When the browser closes" as "until the app closes"**: phones stop apps in the background, so people would lose progress at random.

## Consequences

- It works with the SDK versions that download SDK Core and report the created response's ID: iOS and Android 2.4.0, React Native 3.4.0, Flutter 1.4.0.
- A survey with Finish later waits for one more request before it opens in an app. If that fails, the survey opens without Finish later. One that has a key stays away until its next trigger instead of starting a second response.
- If the app is closed before SDK Core hears that the response was created, that response can't be continued.
- SDK Core remembers that a survey was closed only until the app starts again.
- SDK Core doesn't hear about a Restart. A survey restarted and closed before a new answer stays away until the next app start, like any closed one.
