// ============================================================
// FITNESS BASICS, built in: the questions a gym owner or a member at the
// desk asks most, answered in two or three sentences with no model at all.
//
// Used when the cloud brain is off or can't be reached. General, widely
// agreed guidance for healthy adults -- never a diagnosis or a dose for
// someone ill, and it says so where that matters.
// ============================================================
const lower = (t) => String(t || '').toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();

const FACTS = [
  [/\bsteroids?\b|\banabolic|\bsarms?\b|\btestosterone (?:injection|shot)s?\b/, "I'd steer clear, and steer members clear too. Steroids without a doctor's prescription risk the heart, liver and hormones, and they're banned in sport. Food, sleep and steady training get most people much further than they expect."],
  [/\bcreatine\b/, 'Creatine helps your muscles make quick energy, so you get an extra rep or two and build strength a little faster. Three to five grams of creatine monohydrate a day is the usual amount, any time of day. It is one of the best studied supplements for healthy adults; anyone with a kidney problem should ask a doctor first.'],
  [/\bpre[- ]?workout\b|\bcaffeine\b/, 'Pre-workout is mostly caffeine, so a strong coffee half an hour before training does much the same. Keep caffeine under about 400 milligrams a day, and skip it in the evening or sleep suffers.'],
  [/\bwhey\b|\bprotein (?:powder|shake|supplement)s?\b/, "Whey is just milk protein in powder form: handy when food falls short, not a must. One scoop gives roughly 20 to 25 grams. If it upsets the stomach, an isolate or a plant protein usually sits better."],
  [/\bprotein\b/, 'For building muscle, aim for about 1.6 to 2 grams of protein per kilo of body weight a day, spread over your meals. A 70 kilo person needs around 110 to 140 grams. Eggs, chicken, fish, paneer, curd, dal, soya and whey all count.'],
  [/\b(?:belly|stomach|tummy) fat\b|\bspot reduc\w*|\bsix[- ]?pack\b|\bpet (?:kam|andar)\b/, "You can't burn fat from one spot; crunches build the muscle, not the gap. Eat a little less than you use, keep protein high, lift weights and walk daily, and the waist follows over a few months."],
  [/\b(?:lose|losing|loose|reduce|cut|drop) (?:some |my |the |body )?(?:weight|fat|kilos?|kgs?)\b|\b(?:weight|fat) loss\b|\bwajan (?:kam|ghata)|\bcalorie deficit\b/, 'Eat about 300 to 500 calories a day less than you burn, keep protein up, lift weights two to four times a week and walk every day. Half a kilo a week is a good, lasting pace. Crash diets mostly come back.'],
  [/\b(?:gain|build|put on|building|gaining) (?:some |more |lean )?(?:muscles?|mass|weight|size)\b|\bmuscle (?:gain|growth|building)\b|\bbulk(?:ing)?\b/, 'Train each muscle twice a week, add a little weight or a rep whenever you can, and eat 200 to 300 calories above your needs with plenty of protein. Sleep seven to nine hours. Expect one to two kilos a month at the start, then slower.'],
  [/\bhow (?:many|much) (?:days|times|often)\b.*\b(?:gym|train|work ?out|exercise|lift)\b|\bhow often\b.*\b(?:train|work ?out|exercise|gym|lift)\b/, 'Three to four days a week is plenty for most people. A beginner does very well on three full-body days with a rest day between. Turning up every week matters more than training every day.'],
  [/\brest days?\b|\bover ?train\w*|\brecovery\b/, 'Muscle is built while you rest, not while you lift. Give a muscle about 48 hours before training it hard again, and keep one or two easy days a week. Poor sleep, falling strength and constant soreness are signs to back off.'],
  [/\b(?:sore|soreness|doms)\b|\bmuscle pain after\b/, 'Soreness a day or two after training is normal, most of all after something new, and it fades in a few days. Light movement, a walk and good sleep help. Sharp pain, swelling or pain in a joint is different: stop, and get it looked at.'],
  [/\bwarm[- ]?up\b/, 'Five to ten minutes: a brisk walk or cycle, a few leg swings and arm circles, then one or two light sets of the first exercise. Save long, held stretches for after the workout.'],
  [/\bstretch(?:ing|es)?\b|\bcool[- ]?down\b/, 'Move first, hold later: easy moving stretches before training, and held stretches of 20 to 30 seconds after it, when the muscles are warm. It keeps you mobile, though it will not prevent every sore muscle.'],
  [/\bcardio\b/, "Do both. Weights keep and build muscle, cardio looks after the heart and burns some extra. If it's the same session, lift first while you're fresh, then do the cardio. About 150 minutes of moderate cardio a week is a good target, and brisk walking counts."],
  [/\bbmi\b/, 'BMI is weight in kilos divided by height in metres, squared. For Indian adults, 18.5 to 23 is usually called healthy. It can\'t tell muscle from fat, so for people who train, waist size and photos say more.'],
  [/\bcalories?\b/, 'As a rough start, multiply body weight in kilos by 30 to 33 for a moderately active adult: around 2,100 to 2,300 calories for 70 kilos. Go 300 to 500 below that to lose fat, or 200 to 300 above it to gain, then adjust by the scale after two weeks.'],
  [/\bhow much water\b|\bwater (?:intake|per day|a day)\b|\bhydrat\w+/, 'Around two and a half to three and a half litres a day for most adults in our weather, and more when you sweat a lot. Pale yellow urine means you are doing fine.'],
  [/\bhow (?:much|many hours).*\bsleep\b|\bsleep (?:important|matter|hours)\b|\bimportan\w+ of sleep\b/, 'Seven to nine hours. Short sleep makes you hungrier, weaker in the gym and slower to build muscle. A fixed wake-up time and no screens for the last half hour help more than any supplement.'],
  [/\b(?:intermittent )?fasting\b/, 'Fasting works by helping some people eat less, not by magic; total food over the day still decides the result. If you train, keep protein high in the eating window. People with diabetes, or who are pregnant, should ask a doctor first.'],
  [/\bprogressive overload\b/, "Progressive overload means asking a little more of the muscle over time: one more rep, a bit more weight, or an extra set. It's the main reason muscles keep growing, so write the numbers down."],
  [/\b(?:beginners?|new(?:bie| to (?:the )?gym)|start(?:ing)? (?:the )?gym)\b.*\b(?:workout|plan|routine|exercise|do|train|start)\b|\b(?:workout|plan|routine) for (?:a |an )?beginners?\b/, 'Three days a week, full body: a squat or leg press, a push like the bench or push-ups, a pull like rows or pulldowns, a shoulder press and a plank. Two or three sets of 8 to 12, stopping a rep or two before failure. Add a little weight each week.'],
  [/\b(?:best time|morning or evening|when should)\b.*\b(?:train|work ?out|exercise|gym)\b/, 'The best time is the one you can keep. People are usually a touch stronger in the late afternoon, but a morning you never miss beats an evening you often do.'],
  [/\b(?:best|good|which|what) (?:diet|food|meals?)\b|\bwhat (?:should|to|can) (?:i |we |they |members )?eat\b|\bdiet (?:plan|chart|tips?)\b/, 'Build each meal around protein (eggs, chicken, fish, paneer, dal, curd), add vegetables, and keep rice or roti to what your training needs. Eat a light meal with some carbs an hour or two before training, and a proper one after. For a member with a health condition, send them to a dietitian.'],
  [/\bmacros?\b|\bmacronutrients?\b/, 'Macros are protein, carbs and fat. Protein and carbs have 4 calories a gram, fat has 9. Set protein first, keep fat around 0.8 grams per kilo of body weight, and let carbs fill the rest.'],
  [/\b(?:back|knee|shoulder|neck|joint|elbow|wrist) pain\b|\binjur(?:y|ed|ies)\b/, "Pain that's sharp, swells, or lasts more than a week needs a doctor or a physio, not a workaround. Until then, skip the movements that hurt and train what doesn't."],
  [/\bplateau\b|\bnot (?:gaining|losing|growing)\b/, 'Check the basics first: is food being tracked honestly, is sleep over seven hours, are the weights going up? Then change one thing, a few hundred calories or one extra set, and give it two to three weeks.'],
  [/\bheart rate\b/, "A rough maximum is 220 minus your age. Easy, talk-while-you-move cardio sits around 60 to 70 percent of that, and hard intervals around 80 to 90. It's an estimate, so go by breath as well."],
];

/** A built-in answer to a common fitness question, or null. */
export function knowFor(text) {
  const t = lower(text);
  if (!t || t.length > 240) return null;
  const hit = FACTS.find(([re]) => re.test(t));
  return hit ? hit[1] : null;
}
