# Agent Instructions

| Source | Authority and Ownership |
| --- | --- |
| `AGENTS.md` | Defines project instructions, scope, and documentation authority. Applicable project instructions override global defaults. |
| [`.agents/PROJECT.md`](.agents/PROJECT.md) | Consult the relevant sections for project constraints, durable facts, maintenance decisions, and rationale. This file doesn’t override agent instructions. |

## General

- **Disclosure:** The repository is public and open source.
- **Accepted limitations:** When the project chooses to leave a known shortfall in observable behavior, record it as an [accepted limitation](.agents/PROJECT.md#accepted-limitations). Name the affected inputs or conditions and link to any details documented elsewhere.
- **Option documentation:** The `PluginOptions` block in the [README](README.md#options) mirrors the JSDoc on [`PluginOptions`](src/types/index.d.ts). Update both in the same change.

## Review Formatting Behavior

- **Contract:** The README, the `PluginOptions` JSDoc, and the [option descriptions](src/index.ts) define the plugin’s guarantees. Tests establish behavior for the cases they exercise. Other source comments explain mechanisms and limitations without adding guarantees.
- **Scalar spelling and style:** Preserve a [scalar’s source spelling](.agents/PROJECT.md#scalar-spelling) when `yaml` would rewrite its value. Also preserve the selected style of an untagged `<<` string in a YAML 1.1 document when `yaml` would discard that style.
- **Defects:** Report a plugin defect when it breaks a guarantee, changes data in a way no enabled option documents, crashes on input plain Prettier formats, or changes its own output on a second pass with the same options. Apply the [accepted limitations](.agents/PROJECT.md#accepted-limitations) to all four criteria. Use the comparisons in **Evidence** to exclude failures caused solely by plain Prettier or `yaml`. Apply **Scalar spelling and style** even when `yaml` alone reproduces the change.
- **Evidence:** Give the input and formatting options. Show the plugin’s output or diagnostic alongside the results from plain Prettier and from `yaml` alone. Run the unmodified `yaml` library with the plugin’s relevant parse and print settings, without the plugin’s custom tags or edits to parsed nodes. State the settings used for that comparison. For a data change, compare the parsed input and output. For instability, show both plugin passes with identical settings and check whether plain Prettier makes the same change to the affected text on its second pass.
    - **Preprocessor output:** If neither plain Prettier nor `yaml` alone reproduces the problem on the original input, capture the text passed to Prettier on each affected pass. With only the built-in YAML parser, list a capture plugin immediately before this plugin and spread `parsers.yaml` from `prettier/plugins/yaml` into its `parsers.yaml`. With a prior YAML plugin, wrap its active parser in place, preserving plugin order and the other hooks, including `preprocess`, with their original receivers. In either case, have the `parse` wrapper save the text and return the result of calling the original `parse` with its original receiver and all arguments. Confirm that formatting the original input with the failing options still reproduces the symptom. Check the captured YAML for data changes the options do not document or a style that contradicts an enabled option’s documented effect. Report either as a preprocessing defect. Run plain Prettier on the captured text with the same Prettier options and compare the reported property before and after that printer step.
