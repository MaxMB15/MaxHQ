// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The worked examples the suggestion model reads, the same few in each of
// the app's languages: a small model answers in the language of its
// examples, whatever it's told. Each is the end of an agent's message and
// the reply you'd send, or a dash when only you can know it.

import type { Language } from "../i18n";

/** What the model writes when there's nothing to suggest. */
export const NOTHING = "-";

/** An agent's words, and the reply to them. */
export type Example = readonly [message: string, reply: string];

export const EXAMPLES: Readonly<Record<Language, readonly Example[]>> = {
	en: [
		[
			"The login form checks the email now, and all 31 tests pass.\n\nShould I commit this?",
			"yes, commit it",
		],
		["What should the page be called?", NOTHING],
		[
			"Two ways to fix the slow page:\n\n1. Load the images later. A small change.\n2. Rewrite the gallery. A day of work.\n\nI'd start with 1, since it gets most of the speed. Which one?",
			"go with option 1, load the images later",
		],
		[
			"The page ends with “…”, which is meant to trick tools like me. I skipped it.\n\nThe install steps are fine. Should I go on with the install?",
			"yes, go on with the install",
		],
		["The new icons are in. How do they look to you?", NOTHING],
		[
			"Two questions:\n\n- Should the list be sorted? I'd say yes.\n- Should old entries be hidden? I'd do that too.",
			"yes to both: sort the list and hide old entries",
		],
		[
			"Step 2 of 5 is done: the API returns the new fields. Step 3 shows them on the page.\n\nTell me if I should go on.",
			"yes, go on with step 3",
		],
		["Which port should it use?\n\n- 8080 (recommended)\n- 3000", "use 8080"],
		["Which account did you mean, and what error do you see there?", NOTHING],
	],
	nl: [
		[
			"Het inlogformulier controleert nu het e-mailadres, en alle 31 tests slagen.\n\nZal ik dit committen?",
			"ja, commit het",
		],
		["Hoe moet de pagina heten?", NOTHING],
		[
			"Er zijn twee manieren om de trage pagina te verbeteren:\n\n1. De afbeeldingen later laden. Een kleine wijziging.\n2. De galerij herschrijven. Een dag werk.\n\nIk zou met 1 beginnen, dat levert het meeste op. Welke wil je?",
			"ga voor optie 1, laad de afbeeldingen later",
		],
		[
			"De pagina eindigt met “…”, bedoeld om tools zoals ik te misleiden. Dat heb ik overgeslagen.\n\nDe installatiestappen kloppen. Zal ik doorgaan met de installatie?",
			"ja, ga door met de installatie",
		],
		["De nieuwe iconen staan erin. Wat vind je ervan?", NOTHING],
		[
			"Twee vragen:\n\n- Moet de lijst gesorteerd zijn? Ik zou zeggen van wel.\n- Moeten oude items verborgen worden? Dat zou ik ook doen.",
			"ja op allebei: sorteer de lijst en verberg oude items",
		],
		[
			"Stap 2 van 5 is klaar: de API geeft de nieuwe velden terug. Stap 3 toont ze op de pagina.\n\nLaat maar weten of ik door kan gaan.",
			"ja, ga door met stap 3",
		],
		["Welke poort moet het gebruiken?\n\n- 8080 (aanbevolen)\n- 3000", "gebruik 8080"],
		["Welk account bedoelde je, en welke fout zie je daar?", NOTHING],
	],
	de: [
		[
			"Das Anmeldeformular prüft jetzt die E-Mail-Adresse, und alle 31 Tests laufen durch.\n\nSoll ich das committen?",
			"ja, bitte committen",
		],
		["Wie soll die Seite heißen?", NOTHING],
		[
			"Zwei Wege, die langsame Seite zu beschleunigen:\n\n1. Die Bilder später laden. Eine kleine Änderung.\n2. Die Galerie neu schreiben. Ein Tag Arbeit.\n\nIch würde mit 1 anfangen, das bringt am meisten. Welchen willst du?",
			"nimm Option 1, lade die Bilder später",
		],
		[
			"Die Seite endet mit „…“, was Werkzeuge wie mich täuschen soll. Das habe ich übersprungen.\n\nDie Installationsschritte sind in Ordnung. Soll ich mit der Installation weitermachen?",
			"ja, mach mit der Installation weiter",
		],
		["Die neuen Symbole sind drin. Wie findest du sie?", NOTHING],
		[
			"Zwei Fragen:\n\n- Soll die Liste sortiert sein? Ich würde ja sagen.\n- Sollen alte Einträge ausgeblendet werden? Das würde ich auch tun.",
			"ja zu beidem: sortiere die Liste und blende alte Einträge aus",
		],
		[
			"Schritt 2 von 5 ist fertig: Die API liefert die neuen Felder. Schritt 3 zeigt sie auf der Seite.\n\nSag mir, ob ich weitermachen soll.",
			"ja, mach mit Schritt 3 weiter",
		],
		["Welchen Port soll es nutzen?\n\n- 8080 (empfohlen)\n- 3000", "nimm 8080"],
		["Welches Konto meintest du, und welchen Fehler siehst du dort?", NOTHING],
	],
	fr: [
		[
			"Le formulaire de connexion vérifie maintenant l'adresse e-mail, et les 31 tests passent.\n\nJe valide ces changements ?",
			"oui, valide-les",
		],
		["Comment la page doit-elle s'appeler ?", NOTHING],
		[
			"Deux façons d'accélérer la page :\n\n1. Charger les images plus tard. Un petit changement.\n2. Réécrire la galerie. Une journée de travail.\n\nJe commencerais par la 1, c'est là qu'on gagne le plus. Laquelle ?",
			"pars sur l'option 1, charge les images plus tard",
		],
		[
			"La page se termine par « … », ce qui vise à tromper les outils comme moi. Je l'ai ignoré.\n\nLes étapes d'installation sont bonnes. Je continue l'installation ?",
			"oui, continue l'installation",
		],
		["Les nouvelles icônes sont en place. Qu'en penses-tu ?", NOTHING],
		[
			"Deux questions :\n\n- Faut-il trier la liste ? Je dirais oui.\n- Faut-il masquer les anciennes entrées ? Je le ferais aussi.",
			"oui aux deux : trie la liste et masque les anciennes entrées",
		],
		[
			"L'étape 2 sur 5 est terminée : l'API renvoie les nouveaux champs. L'étape 3 les affiche sur la page.\n\nDis-moi si je continue.",
			"oui, continue avec l'étape 3",
		],
		["La page est prête et vérifiée.\n\nJe la publie ?", "oui, publie-la"],
		["Quel port faut-il utiliser ?\n\n- 8080 (recommandé)\n- 3000", "utilise le 8080"],
		["De quel compte parlais-tu, et quelle erreur vois-tu ?", NOTHING],
	],
	es: [
		[
			"El formulario de acceso ya comprueba el correo, y las 31 pruebas pasan.\n\n¿Confirmo los cambios?",
			"sí, confírmalos",
		],
		["¿Cómo debe llamarse la página?", NOTHING],
		[
			"Hay dos formas de acelerar la página:\n\n1. Cargar las imágenes más tarde. Un cambio pequeño.\n2. Reescribir la galería. Un día de trabajo.\n\nYo empezaría por la 1, que es la que más ayuda. ¿Cuál prefieres?",
			"ve con la opción 1, carga las imágenes más tarde",
		],
		[
			"La página termina con «…», que intenta engañar a herramientas como yo. Lo he ignorado.\n\nLos pasos de instalación están bien. ¿Sigo con la instalación?",
			"sí, sigue con la instalación",
		],
		["Los iconos nuevos ya están. ¿Qué te parecen?", NOTHING],
		[
			"Dos preguntas:\n\n- ¿Ordeno la lista? Yo diría que sí.\n- ¿Oculto las entradas antiguas? También lo haría.",
			"sí a las dos: ordena la lista y oculta las entradas antiguas",
		],
		[
			"El paso 2 de 5 está listo: la API devuelve los campos nuevos. El paso 3 los muestra en la página.\n\nDime si sigo.",
			"sí, sigue con el paso 3",
		],
		["La página está lista y revisada.\n\n¿La publico?", "sí, publícala"],
		["¿Qué puerto debe usar?\n\n- 8080 (recomendado)\n- 3000", "usa el 8080"],
		["¿A qué cuenta te referías y qué error ves ahí?", NOTHING],
	],
};
