# Security

## Reporting a problem

Please report security problems privately, not in a public issue: on this repository, open
**Security › Report a vulnerability**. Say which version you use (ReelRoom app › Settings or the file name
of your download), what happens and how to make it happen. You'll get an answer within a week.

## Supported versions

Only the newest version gets security fixes. The app offers **Update** by itself; the newest file is always at
[reelroom.apk](https://raw.githubusercontent.com/paresh-112/reelroom-releases/main/reelroom.apk).

## How rooms are protected

- **The room link is the first lock.** A room is only visible to people who have its link.
- **The host decides who comes in.** Someone who opens the link waits outside. They see no faces, hear no
  sound and get no video until the host taps Admit. Only the host can remove someone, and a removed person
  can't come back unless the host allows it.
- **No one can pretend to be the host.** The host's device key is part of the room link.
- **Connection messages are encrypted** with a room key that only admitted people hold. The key changes
  when the host removes someone.
- **Video and sound go straight between the devices** in the room. They don't go through our servers.
  If a network blocks a direct connection, an optional relay carries the encrypted stream without being
  able to see it.
- **Nothing is recorded or uploaded.** Memory photos and drawings are saved only on your own phone.

## What the Android app can access

| Permission | Why |
|---|---|
| Camera, microphone | Only after you join a room and allow it |
| Screen capture | Only when you tap Share and confirm Android's "Share screen" window; stopped from the notification any time |
| Notifications | Shows "In ReelRoom" with Stop sharing and Leave buttons |
| Install packages | To install updates you approve |

The app opens only the ReelRoom website and sends other links to your browser.
