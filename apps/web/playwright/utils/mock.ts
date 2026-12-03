export const MOCK_PASSWORD = "Mock_password_for_testing_0nly";

export const mockUsers = {
  onboarding: [
    {
      name: "Onboarding User 1",
      email: "onboarding1@formbricks.com",
      password: MOCK_PASSWORD,
    },
    {
      name: "Onboarding User 2",
      email: "onboarding2@formbricks.com",
      password: MOCK_PASSWORD,
    },
    {
      name: "Onboarding User 3",
      email: "onboarding3@formbricks.com",
      password: MOCK_PASSWORD,
    },
  ],
  survey: [
    {
      name: "Survey User 1",
      email: "survey1@formbricks.com",
      password: MOCK_PASSWORD,
    },
    {
      name: "Survey User 2",
      email: "survey2@formbricks.com",
      password: MOCK_PASSWORD,
    },
    {
      name: "Survey User 3",
      email: "survey3@formbricks.com",
      password: MOCK_PASSWORD,
    },
    {
      name: "Survey User 4",
      email: "survey4@formbricks.com",
      password: MOCK_PASSWORD,
    },
  ],
  js: [
    {
      name: "JS User 1",
      email: "js1@formbricks.com",
      password: MOCK_PASSWORD,
    },
  ],
  action: [
    {
      name: "Action User 1",
      email: "action1@formbricks.com",
    },
    {
      name: "Action User 2",
      email: "action2@formbricks.com",
    },
    {
      name: "Action User 3",
      email: "action3@formbricks.com",
    },
    {
      name: "Action User 4",
      email: "action4@formbricks.com",
    },
    {
      name: "Action User 5",
      email: "action5@formbricks.com",
    },
    {
      name: "Action User 6",
      email: "action6@formbricks.com",
    },
  ],
  organization: [
    {
      name: "Organization User 1",
      email: "organization1@formbricks.com",
    },
    {
      name: "Organization User 2",
      email: "organization2@formbricks.com",
    },
  ],
};

export const organizations = {
  onboarding: [
    {
      role: "Founder",
      useCase: "Increase conversion",
      workspaceName: "My Workspace",
    },
  ],
};

export const surveys = {
  /** What `createSurvey` builds in the editor. */
  createAndSubmit: {
    welcomeCard: {
      headline: "Welcome to My Testing Survey Welcome Card!",
      description: "the description of my Welcome Card!",
    },
    openTextQuestion: {
      question: "Open Text Question",
      description: "Open Text Description",
      placeholder: "Placeholder",
    },
    singleSelectQuestion: {
      question: "Single Select Question",
      description: "Single Select Description",
      options: ["Option 1", "Option 2"],
    },
    ratingQuestion: {
      question: "Rating Question",
      description: "Rating Description",
      lowLabel: "My Lower Label",
      highLabel: "My Upper Label",
    },
    pictureSelectQuestion: {
      question: "Picture Select Question",
      description: "Picture Select Description",
      firstChoiceAltText: "Blue coffee mug on a desk",
    },
    matrix: {
      question: "How much do you love these flowers?",
      description: "0: Not at all, 3: Love it",
      rows: ["Roses", "Trees", "Ocean"],
      columns: ["0", "1", "2", "3"],
    },
  },
  /** What `createSurveyWithLogic` builds in the editor, before its rules. */
  createWithLogicAndSubmit: {
    openTextQuestion: {
      question: "Open Text Question",
      placeholder: "Placeholder",
    },
    singleSelectQuestion: {
      question: "Single Select Question",
      options: ["Option 1", "Option 2"],
    },
    ratingQuestion: {
      question: "Rating Question",
      lowLabel: "My Lower Label",
      highLabel: "My Upper Label",
    },
    npsQuestion: {
      question: "NPS Question",
      lowLabel: "My Lower Label",
      highLabel: "My Upper Label",
    },
  },
};

export type CreateSurveyParams = typeof surveys.createAndSubmit;
export type CreateSurveyWithLogicParams = typeof surveys.createWithLogicAndSubmit;
