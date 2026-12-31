# Measuring speed

Always say where a figure comes from. There are four kinds, and they are not comparable:

| Kind | How |
|---|---|
| A real phone | The performance test in the app, run by a person |
| Desktop browser | The same test, or `load.spec.ts` with `LOAD_SLOWER=1` |
| Desktop browser, slowed down | `load.spec.ts`. The page is slowed four times, and workers are not |
| Automated browser | CI. The result says "Run by an automated browser". It draws 3D without a graphics chip, so its 3D figures mean nothing for a phone |

**The load beside the checks is synthetic. None of these figures say how fast SPICE would be.**

## On a phone

For a Samsung Galaxy S24 Ultra, or any other:

1. Open the app and make sure it is the new version: **Settings → Working without internet → Check for a new version**.
2. Charge the phone above 20 %, and unplug it. Turn off its own power saving. Let it cool down if it is warm. Close other apps.
3. In **Settings → Performance**, choose **Balanced** and leave **Rendering quality** on **Automatic**.
4. Tap **Performance test**, choose **Light**, and start it. Keep the page open and the screen on.
5. When it says **Complete**, tap **Copy the result** and paste it into a message or a note.
6. Do the same with **Standard**, three times, with a minute between them. The middle one counts.
7. Then **Stress**, once. It takes up to 6 minutes, and the page can stop answering for a second at a time.
8. If you like, repeat Standard with **Performance** and **High Fidelity**.

A test that says **NOT COMPLETE** is still useful. Copy it too, and say what happened. Switching to another app stops a test, because a hidden page is slowed down and its figures would be wrong.

The test uses made-up projects in a database of its own, which it deletes afterwards. It never opens yours, and it sends nothing. What is copied is what you see: browser, cores, screen size and settings, and no name or project.

## What it measures

| Line | From when to when |
|---|---|
| Open the project | From asking until it is open, read from storage |
| One edit | Until the edit has passed every safeguard. The middle one of five |
| Save | Until it is stored |
| First and all check results | From asking until each is there |
| Longest pause of the page | The longest time without a new picture, during those edits |
| Beside a synthetic load | The same, with a worker kept busy |
| Stopping a synthetic load | Until its worker has ended |
| 3D | Building the board, and drawing up to 40 pictures from all sides in about 6 seconds, without reflections |
| Starting a worker | The middle one of ten |
| Page memory | The browser's rough figure, before and after those ten |

| Level | Boards | Stops after |
|---|---|---|
| Light | 25 and 100 components | 1 minute |
| Standard | 25, 100, 400 | 2 minutes |
| Stress | 25, 100, 400, 400 dense with 8 layers, 1,000, 1,600 | 6 minutes |

These are test loads. They are not limits on a project.

## From the repository

`npm run test:e2e -- load` prints the figures for 25, 100 and 400 chips. `LOAD_SIZES=1000,1600` and `LOAD_SLOWER=1` change that.
