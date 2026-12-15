// Title/description language does not establish the spoken audio language.
export function hasEnglishAudio(video) {
  const language = video?.snippet?.defaultAudioLanguage;
  if (typeof language !== 'string' || !language) return false;
  try {return new Intl.Locale(language).language === 'en';}
  catch {return false;}
}
