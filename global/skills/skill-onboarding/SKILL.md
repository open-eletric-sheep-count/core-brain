---
name: skill-onboarding
description: "Gives the fixed templates to show the USER (ask, ask new, started, progress, stalled, done, home skill, later), the shell command that answers the notice, how the main session launches and watches the worker, and how the worker installs each skill: check the SKILL.md standard and write its search-questions.txt so the search trains itself. Use when a message carries a [skill-onboarding] notice from Core Brain, or when you are the background worker that installs skills."
---

# Installing skills into Core Brain

Core Brain adds a `[skill-onboarding]` notice to a **main session's** message (never a subagent's) when
skills still need to be installed or a skill sits only in a client's home folder. The notice names one or
more **templates** and their **values**. The USER is asked **once**; after a yes, a background worker
installs every skill, 5 at a time, and the USER only sees the progress — in
the session that said «start», and only there.

Everything is answered with **the shell command the notice gives** on its `command:` line (below called
`<command>`), for example `<command> start`. It is a shell command, not an MCP tool, so it works in any
session, even one opened before Core Brain was updated. If you lost the notice, any later main-session
message brings it again.

## The rules for every template

1. **Show the HEADER first, then the template as written below**: same order, same lines. Translate the words into
   the USER's language; never change the numbers, the skill ids or the structure. Fill `{name}` with the
   notice's value of that name.
2. **A question goes last, in a paragraph of its own**, so the USER sees exactly what is asked.
3. **Nothing is installed before the USER says yes.** «Yes» → run `<command> start` and follow its reply.
   «Not now» → `<command> later`, then show LATER.

## Templates

### HEADER

Every template below is shown **after this header**, with `{version}` from the notice:

```text
                       ..-@@#--.   ..
                -@@#*++-..#*...-+#@@@*.
             -**+*#-**.   @   -**-.@+@+**+++.
         *##*-   *+   +*+##**+.   -# .#- .@@*
        .@***+.  #-   -+#@@**+--..**   ** @.+#.
       +#.   .+*+@***+-  .@   .-+@@@*+++#@@-.-@*+
    .+##--+++++*@@@*-     #-   -#+.#+   ##@+--+@@.
    -@@#-.    **.-# .+**-.*@*+#+    #+.#+ +*  #++*
     @..**--+#-   @.    -@@@@@@+++++*@@#.  #-**  #*-
    .@..-*@@@++--.*#--+**@@@@@@+.    **.-+*#@@*++#@*
    @@@-. #+#- ..-@@@.   +#+*# .+**- #+ -***#@#. .@
      ** +*  #+  #+ -#- +*   #+   .*@@@#.   .@ +#*#
       +@@+-..##@+.--+@@@++++@@@*+-..#*+**-  @. +@@-
        ++...-+#@*-..-@*@-  -#+@.    +*   -**###+
                 **.+#   ***#  .@+--+@@@*++++@#-
                  *@@+++++@@*.  @@@- #+-**-.#-
                   .        .+### .**@--+*@@@
                              .*#.  *@+.
                                .#+  **
                                  @@**@+

  ____ ___  ____  _____   ____  ____      _    ___ _   _
 / ___/ _ \|  _ \| ____| | __ )|  _ \    / \  |_ _| \ | |
| |  | | | | |_) |  _|   |  _ \| |_) |  / _ \  | ||  \| |
| |__| |_| |  _ <| |___  | |_) |  _ <  / ___ \ | || |\  |
 \____\___/|_| \_\_____| |____/|_| \_\/_/   \_\___|_| \_|

  Core Brain v{version}
```

### ASK

> **Core Brain is installed.** {pending} skills still need to be installed so the skill search finds them
> well. The installation runs by itself in the background, in small batches, and its training rests now
> and then so the machine stays usable; you only see the progress.
>
> May I install the skills?

### ASK_NEW

> **{added} new skills arrived.** {pending} skills still need to be installed; the installation runs by
> itself in the background.
>
> May I install them?

### STARTED

> **Installing the skills in the background.** You can go on working; I will show the progress every 10%.

### ELSEWHERE

> **The skills' installation already started in another session.** Nothing to do here: that session shows
> the progress.

No question and no numbers: only the session that said «start» sees the progress and the end.

### PROGRESS

> **{percent}% of the skills installed** ({installed} of {total}). Continuing the installation.

### STALLED

> **The skills' installation stopped at {installed} of {total}.** I am starting it again.

No question: launch the worker again exactly as after «start» (see "The main session").

### DONE

> **All the skills are installed.** The skill search is ready.

When `skipped` is not «none», add: **These skills could not be installed:** {skipped}. — and ask the USER
how to go on with them (give permission, move them to a folder that can be written, or leave them).

### HOME_SKILL

> **I found skills in a client's home folder that Core Brain does not have:** {skills}.
> Installed there, only that client sees them, and the skill search does not find them.
>
> Do you want me to move them into Core Brain?

Shown once per skill: Core Brain never asks about the same one again. On «yes»: copy the folder into the
first folder of the skill hub's `sources` (the skill-gateway `config.json`; by default
`~/.config/core-brain/skills`), adapt any path that expected the home folder, install it as below, check
that `skills_search` finds it, and only then remove the home copy, after the USER says yes to that too.
When that first source **is** the home folder itself, there is nothing to move: install it as below.

### LATER

> **All right: I will not ask again until new skills arrive.**

## The main session

After `<command> start`:

1. **Launch one background subagent** with the brief `start` printed. Do not install the skills in the
   conversation: the conversation stays free for the USER.
2. **Show STARTED.**
3. **Watch it**: every few minutes run `<command> status`. When the reply says
   «Show the USER», show that PROGRESS. A notice with PROGRESS, STALLED or DONE is shown the same way.
4. **When the worker ends**, a notice brings DONE; show it.

## The worker

You are the background subagent. Repeat until the command says **done**:

1. Run `<command> next` in the shell (the brief gives it with its full path).
2. It lists up to 5 skills with their folders: install each one as below, then go back to 1.

If a folder cannot be written, run `<command> skip <id> --reason "no permission"` and go on: the main
session shows them to the USER at the end.

## Installing one skill

In the skill's folder:

1. **Check the SKILL.md standard** and fix what is off:
   - the folder name is the id, in lowercase with hyphens, and the file is named exactly `SKILL.md`;
   - `name` in the header equals the folder name;
   - the `description` is in English, at most 600 characters, and says what the skill does and ends
     with a sentence that starts with `Use when` (when to use it, in the words an agent or the USER would
     search for) — add that sentence when it is missing: measured on 2026-12-26, it made the search find
     the skill first much more often for questions in other words;
   - the header is valid YAML: a description that contains `: ` goes in double quotes.
2. **Write `search-questions.txt`**: 5 questions, one per line, the way an agent or the USER would ask for
   this task **without the skill's name**. Three close to the description's words, two in other words; one
   of them may be in another language (the search understands many). Read the skill first; do not copy
   its description.
3. **Training runs by itself**: within about 30 seconds the Core Brain service sees the new file and trains
   the search on it, on the CPU, without waiting for a search. Editing the file later trains it again.
