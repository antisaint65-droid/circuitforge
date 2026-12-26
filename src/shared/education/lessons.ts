export interface Lesson {
  title: string;
  body: string;
}

/** Lesson text, keyed by topic. `rule:` entries explain a validation rule. */
export const LESSONS: Readonly<Record<string, Lesson>> = {
  'hub:one-project': {
    title: 'One project, six studios',
    body: 'Each studio opens the same project. Connect two pins in the schematic, and the board, the simulator and the firmware all see that connection.',
  },
  'project:checks': {
    title: 'What the checks look for',
    body: 'Electrical checks (ERC) look for wiring mistakes, such as two outputs fighting over one net. Design-rule checks (DRC) look for a board that a factory cannot make, such as tracks that are too thin.',
  },
  'project:checkpoints': {
    title: 'When to save a checkpoint',
    body: 'Every change saves by itself. A checkpoint is a named copy you can go back to, so make one before you try something risky.',
  },
  'studio:board3d': {
    title: 'Board layout, in short',
    body: 'A circuit board is copper bonded to insulating layers. Tracks carry signals along a layer, and vias carry them between layers.',
  },
  'studio:schematic': {
    title: 'What a schematic is for',
    body: 'A schematic shows what connects to what, not where parts sit. Each group of connected pins is called a net.',
  },
  'studio:testbench': {
    title: 'Why simulate first',
    body: 'A simulation predicts voltages and currents before you build. It is only as good as its part models, so confirm the result on real hardware.',
  },
  'studio:firmware': {
    title: 'Firmware meets the schematic',
    body: 'Code names a pin; the schematic decides what that pin is wired to. Linking the two shows which code to revisit when the wiring changes.',
  },
  'studio:library': {
    title: 'Three views of one part',
    body: 'A part has a symbol for the schematic, a footprint for the board and often a 3D model. Pin numbers tie them together, so check them against the datasheet.',
  },
  'library:ratings': {
    title: 'Maximum is not a target',
    body: 'Absolute maximum ratings say where damage begins. Design to the recommended conditions, and leave room between the two.',
  },
  'library:footprint': {
    title: 'Check pin 1 on paper',
    body: 'Print the footprint at full size and lay the real part on it before ordering a board. A mirrored or shifted pinout is easy to miss on screen.',
  },
  'library:source': {
    title: 'Why every figure has a source',
    body: 'Parts with similar numbers can differ in pinout and limits. Knowing which page a figure came from lets you check it again in seconds.',
  },
  'studio:mechanical': {
    title: 'Design the box early',
    body: 'Connector positions, mounting holes and tall parts are easy to move on screen and costly to move once a board is made.',
  },
  'rule:missing-definition': {
    title: 'Missing part',
    body: 'Without its definition, nothing knows which pins this part has. Add the part again from the library.',
  },
  'rule:duplicate-id': {
    title: 'Two objects, one id',
    body: 'Ids are hidden labels the app uses to tell objects apart. A clash usually means a file was edited by hand.',
  },
  'rule:broken-link': {
    title: 'Pointing at something deleted',
    body: 'A wire, track or probe still names something that is gone. Delete it or connect it again.',
  },
  'rule:voltage-outside-limits': {
    title: 'Voltage limits',
    body: 'Each part tolerates only a certain range. Outside it, a part may misbehave, wear out early or fail at once.',
  },
  'rule:unsourced-specification': {
    title: 'Where a number comes from',
    body: 'A datasheet figure can be checked by the next person only if you say which datasheet. Without one, treat it as an estimate.',
  },
  'rule:voltage-not-stated': {
    title: 'Give each supply its voltage',
    body: 'Knowing the voltage of a supply lets the checks compare it with limits and flag the higher ones for review.',
  },
  'rule:power-ground-short': {
    title: 'Power joined to ground',
    body: 'With almost no resistance in the way, the supply pushes as much current as it can. Parts, tracks or a battery can overheat.',
  },
  'rule:shorted-part': {
    title: 'A part with nothing to do',
    body: 'Current flows because of a voltage difference between pins. With every pin on one net there is none, so the part has no effect.',
  },
  'rule:pin-voltage-exceeded': {
    title: 'Too much, or too little, for this pin',
    body: 'Each pin has a voltage range it was designed for. A 3.3 V input wired to 5 V may work for a while and then fail.',
  },
  'rule:via-drill-too-small': {
    title: 'Holes a factory can drill',
    body: 'Very fine drills break easily and cost more. Each factory lists the smallest hole it will make.',
  },
  'rule:copper-short': {
    title: 'Touching copper connects',
    body: 'On a real board, copper that touches is joined, whatever the schematic says. The board would not match your circuit.',
  },
  'rule:copper-clearance': {
    title: 'Why copper needs a gap',
    body: 'If two pieces of copper are too close, small variations in etching or a solder bridge can join them.',
  },
  'rule:copper-not-checked': {
    title: 'What was left out',
    body: 'A check can only judge shapes it knows. Look these over yourself until they can be checked.',
  },
  'rule:pin-without-pad': {
    title: 'Pins and pads must match',
    body: 'A pin reaches the board through the pad with the same number. Without one, it cannot be soldered to anything.',
  },
  'rule:duplicate-reference': {
    title: 'Duplicate names',
    body: 'Assembly uses names like R1 to decide which part goes where, so each one must be unique.',
  },
  'rule:dangling-pin': {
    title: 'Connection to nothing',
    body: 'This usually follows deleting or swapping a part. Reconnect the net or remove the leftover connection.',
  },
  'rule:pin-on-two-nets': {
    title: 'One pin, two nets',
    body: 'A pin is a single piece of metal, so two nets that share one are really the same net. Merge them or move one connection.',
  },
  'rule:output-conflict': {
    title: 'Outputs driving each other',
    body: 'When one output pulls high and the other low, a large current can flow between them and damage both parts.',
  },
  'rule:unpowered-input': {
    title: 'No power source',
    body: 'A chip needs a supply on its power pins. Connect the net to a regulator, battery or power connector.',
  },
  'rule:unconnected-pin': {
    title: 'Pin left open',
    body: 'An open input can pick up noise and switch at random. If the pin should stay open, mark it as no-connect.',
  },
  'rule:track-too-narrow': {
    title: 'Track too thin',
    body: 'A thin track heats up more under load, and below the factory limit it may be etched away entirely.',
  },
  'rule:no-board-outline': {
    title: 'Board shape',
    body: 'The outline tells the factory where to cut. You can finish the circuit first and draw it later.',
  },
  'rule:hazardous-voltage': {
    title: 'Dangerous voltage',
    body: 'Higher voltages need wider gaps between copper, proper insulation, and no exposed metal that a person could touch.',
  },
};
