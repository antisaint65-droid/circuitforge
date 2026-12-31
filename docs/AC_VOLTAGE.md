# AC voltage screening: a requirement, not a feature

**Priority: high. Status: not built, waiting for approval. A prerequisite for Phase 8:** simulation must not be connected to the project before this is in place. Until it is, CircuitForge cannot say anything about AC. `hazardous-voltage` compares a number you enter with a DC limit, and nothing else.

AC can be dangerous at lower values than DC. A net with AC on it can therefore pass today's check and still injure someone.

## What the app does until then

- A net's voltage is one number, taken as DC. The field says so, and says that no warning does not mean safe.
- `hazardous-voltage` cannot be muted, says that it ignores AC, and is a recommendation, never a verified result.
- A supply with no voltage is reported as not screened.
- No AC limit is applied anywhere, because none has been agreed and sourced.

## What must be told apart

| Condition | Must hold | Must never |
|---|---|---|
| DC | A steady voltage, or a range | Stand in for AC |
| AC, RMS | The RMS value, frequency and wave shape | Be compared with a DC or a peak limit |
| AC, peak | The peak value, and any DC it rides on | Be worked out from RMS unless the wave is stated to be a sine |
| Transient | Peak, duration and how often | Be judged by limits for steady voltages |
| Unknown | That nobody stated it | Be shown as safe, or left out of the list |

A net can have several at once, such as DC with ripple, or mains with surges. Each one is judged, and the worst counts.

## Why it comes before simulation

A simulator produces AC, peaks and transients. The project has one number for a net's voltage, taken as DC. Without the distinctions above, a simulated 48 V AC would be compared with a DC limit and pass.

So before Phase 8 connects a simulator, items 1 to 4 and 6 below must be done. Simulated values must also be marked as simulated, and never count as stated by a person.

## What it needs

1. **A new project format.** `nominalVoltage` becomes a list of stated conditions, each with its kind, figures, what it is measured against (another net, protective earth) and where the figure came from. Today's numbers carry over as "DC, as entered before AC could be stated", never as confirmed DC.
2. **Commands and screens** to enter them, on nets and voltage domains, with no kind chosen in advance.
3. **Limits with a source.** The standard, edition and clause for each limit, and the conditions it holds for, such as dry or wet, frequency, and who can touch it. Read from the standard itself and approved before use.
4. **Rules** that compare like with like. A net with no limit for its kind is "Can't verify".
5. **Other checks brought along:** part ratings that state RMS or peak, capacitor and insulation ratings, isolated domains, and spacing by working voltage.
6. **Tests:** a safe and an unsafe design for each condition, and one for each mix-up in the table above.

## To decide before starting

- Which standards and editions, and who reads them.
- That projects saved with it will not open in earlier versions.
