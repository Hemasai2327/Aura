/**
 * Project AURA — Google Forms Market Validation Survey Generator
 * Implements the 19-question survey from Blueprint §11 & Appendix A–B.
 *
 * Setup (per Blueprint page 22):
 * 1. Open https://script.google.com and create a new project.
 * 2. Paste this file into Code.gs.
 * 3. Run createAURASurvey() and authorize Google Forms & Sheets permissions.
 * 4. Check the execution log for the public respondent URL, edit URL, and linked Sheet URL.
 *    Test the respondent link in an incognito window before sharing.
 *    Keep the edit link and response spreadsheet private.
 */
function createAURASurvey() {
  var form = FormApp.create('AURA – Digital Communication & Messaging Survey');
  form.setDescription(
    'Voluntary, 18+ only, takes about 4–5 minutes. No name, phone number, email, or private chat transcripts are requested. Negative and neutral feedback are equally valuable.'
  );
  form.setCollectEmail(false);
  form.setAllowResponseEdits(false);
  form.setShowLinkToRespondAgain(false);
  form.setProgressBar(true);

  // Create linked response spreadsheet
  var sheet = SpreadsheetApp.create('AURA – Survey Responses');
  form.setDestination(FormApp.DestinationType.SPREADSHEET, sheet.getId());

  // --- Section 1: Eligibility & Habits (Questions 1–5) ---
  var q1 = form.addMultipleChoiceItem();
  q1.setTitle('1. Are you 18+ and willing to participate?').setRequired(true);

  var mainSection = form.addPageBreakItem().setTitle('Messaging Habits & Experiences');

  q1.setChoices([
    q1.createChoice('Yes (continue)', mainSection),
    q1.createChoice('No (end)', FormApp.PageNavigationType.SUBMIT)
  ]);
  form.addMultipleChoiceItem()
    .setTitle('2. Age group?')
    .setChoiceValues(['18–24', '25–34', '35–44', '45–54', '55+', 'Prefer not to say'])
    .setRequired(true);

  form.addCheckboxItem()
    .setTitle('3. Messaging apps used regularly?')
    .setChoiceValues(['WhatsApp', 'Instagram', 'Telegram', 'Signal', 'Snapchat', 'iMessage/SMS/RCS', 'None'])
    .showOtherOption(true)
    .setRequired(true);

  form.addMultipleChoiceItem()
    .setTitle('4. How often do you message friends, family or partners?')
    .setChoiceValues(['Several times daily', 'Daily', 'Several times weekly', 'Less often', 'Never'])
    .setRequired(true);

  form.addCheckboxItem()
    .setTitle('5. Which people do you primarily message?')
    .setChoiceValues(['Friends', 'Partner/spouse', 'Family', 'Colleagues/classmates', 'None'])
    .showOtherOption(true)
    .setRequired(true);

  // --- Section 2: Problem Validation (Questions 6–9) ---
  form.addPageBreakItem().setTitle('Recent Text Tone & Clarity');

  form.addMultipleChoiceItem()
    .setTitle('6. Last 30 days: frequency of uncertainty about text tone?')
    .setChoiceValues(['Never', 'Once', '2–3 times', '4–9 times', '10+ times', 'Cannot recall'])
    .setRequired(true);

  form.addMultipleChoiceItem()
    .setTitle('7. Last 30 days: disagreements or worry caused by misunderstood tone?')
    .setChoiceValues(['Never', 'Once', '2–3 times', '4+ times', 'Cannot recall'])
    .setRequired(true);

  form.addCheckboxItem()
    .setTitle('8. What do you normally do when text is unclear?')
    .setChoiceValues([
      'Ask directly',
      'Call / send a voice note',
      'Add emojis or more wording',
      'Wait before replying',
      'Interpret without asking',
      'Not experienced'
    ])
    .showOtherOption(true)
    .setRequired(true);

  form.addParagraphTextItem()
    .setTitle('9. Describe the type of misunderstanding, if any.')
    .setHelpText('Optional. Please do not include any identifying details, names, or actual private messages.')
    .setRequired(false);

  // --- Section 3: Neutral Concept Description & Evaluation (Questions 10–16) ---
  var conceptSection = form.addPageBreakItem().setTitle('Concept Evaluation');
  conceptSection.setHelpText(
    'AURA is a proposed messaging app offering optional sender-selected intention, clarification, AI writing suggestions, and avatar expressions. ' +
    '"Okay." could carry a confirmed label like Agreeing or Joking. Optional camera animation mirrors visible movements and cannot establish actual feelings. ' +
    'These are proposed features, not available features.'
  );

  form.addMultipleChoiceItem()
    .setTitle('10. How useful would this concept be personally?')
    .setChoiceValues(['Not at all', 'Slightly', 'Moderately', 'Very', 'Extremely useful', 'Not sure'])
    .setRequired(true);

  form.addCheckboxItem()
    .setTitle('11. Which features would you actually use?')
    .setChoiceValues([
      'Sender-selected intent',
      'Clarify (gentle clarification request)',
      'AI writing suggestions (local only)',
      'Animated avatar',
      'Mood sharing (expiring)',
      'Standard messaging',
      'None'
    ])
    .showOtherOption(true)
    .setRequired(true);

  form.addMultipleChoiceItem()
    .setTitle('12. Comfort with optional, local camera tracking that does not upload raw footage?')
    .setChoiceValues([
      'Very/somewhat uncomfortable',
      'Neutral',
      'Somewhat/very comfortable',
      'Need more information'
    ])
    .setRequired(true);

  form.addCheckboxItem()
    .setTitle('13. Biggest concerns?')
    .setChoiceValues([
      'Privacy/camera',
      'AI mistakes',
      'Misuse / social pressure',
      'Contacts not using it',
      'Friction / extra taps',
      'Battery / performance',
      'Cost',
      'None'
    ])
    .showOtherOption(true)
    .setRequired(true);

  form.addMultipleChoiceItem()
    .setTitle('14. Likelihood of installing free AURA AND inviting one contact?')
    .setChoiceValues(['Definitely/probably not', 'Unsure', 'Probably/definitely would'])
    .setRequired(true);

  form.addMultipleChoiceItem()
    .setTitle('15. How would you prefer to use these features?')
    .setChoiceValues(['Separate messaging app', 'Inside existing app', 'Either', 'Neither', 'Unsure'])
    .setRequired(true);

  form.addMultipleChoiceItem()
    .setTitle('16. Maximum monthly amount for optional premium avatars/animations/themes if essential chat is free?')
    .setChoiceValues(['Would not pay', '₹1–49', '₹50–99', '₹100–199', '₹200–299', '₹300+', 'Unsure'])
    .setRequired(true);

  // --- Section 4: Open Feedback & Early Testing (Questions 17–19) ---
  form.addPageBreakItem().setTitle('Open Feedback');

  form.addParagraphTextItem()
    .setTitle('17. Main reason you would or would not use AURA?')
    .setRequired(false);

  form.addParagraphTextItem()
    .setTitle('18. What would you change or add?')
    .setRequired(false);

  form.addMultipleChoiceItem()
    .setTitle('19. Would you consider early testing if invited later?')
    .setChoiceValues(['Yes', 'Maybe', 'No'])
    .setRequired(true);

  Logger.log('Respondent URL (share this): ' + form.getPublishedUrl());
  Logger.log('Edit URL (keep private): ' + form.getEditUrl());
  Logger.log('Responses Sheet (keep private): ' + sheet.getUrl());
}
