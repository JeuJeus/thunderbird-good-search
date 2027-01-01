// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The feedback mail: a new message in Thunderbird with what helps to answer it
// already filled in. Nothing is sent until the user sends it.

export const FEEDBACK_ADDRESS = "good-search@jeujeus.de";

export interface FeedbackContext {
  readonly addonVersion: string;
  readonly thunderbirdVersion: string;
  readonly os: string;
  readonly arch: string;
}

export interface FeedbackMail {
  readonly to: readonly string[];
  readonly subject: string;
  readonly plainTextBody: string;
  readonly isPlainText: true;
}

/** The feedback mail's fields, with the versions and the system at the end of its text. */
export const feedbackMail = ({ addonVersion, thunderbirdVersion, os, arch }: FeedbackContext): FeedbackMail => ({
  to: [FEEDBACK_ADDRESS],
  subject: `Good Search ${addonVersion}: feedback`,
  plainTextBody: [
    "What happened, or what would you like to see?",
    "",
    "",
    "",
    "---",
    `Good Search ${addonVersion}`,
    `Thunderbird ${thunderbirdVersion}`,
    `${os} ${arch}`,
  ].join("\n"),
  isPlainText: true,
});
