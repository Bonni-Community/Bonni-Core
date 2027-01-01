# Bonni Core x DEV40 – eigener Mitgliederrahmen der Apps

13. Dezember 2026

Ein App-Menüeintrag darf mit presentation: application erklären, dass die App ihre eigene Mitgliedernavigation rendert. Core zeigt für den ausgewählten Eintrag einen vollständigen App-Rahmen. Die allgemeine Mitgliederübersicht bleibt der Einstieg. Ohne die ausdrückliche Angabe bleibt die bisherige Core-Navigation erhalten.

Die Prüfung von App-Zuweisung, aktivierter Installation, passender Modulversion, Profil, freigegebenen Mitgliederabschnitten und Datenschutzhinweis bleibt bestehen. Das Feld ist eine Darstellungsangabe. Unbekannte Werte werden abgewiesen. Das optionale Feld wird nur bei ausdrücklicher Deklaration in die Mitglieder-Navigation projiziert.

Die reguläre Core-Linie ist mit Validierung, Projektion und Frontenddarstellung mitgepflegt. Ihr Frontendbau, die Asset-Integritätsprüfung, zwei fokussierte Backend-Vertragstests und der Frontend-Rahmentest bestehen. Die geänderte Backend-Datei wurde für die lokale Prüfung als ESM-Runtime erzeugt. Eine vollständige Laufzeitprüfung des regulären Core wurde für diese Änderung nicht ausgeführt.

Core x wurde gebaut, typgeprüft und mit den vorhandenen Tests sowie isolierten PostgreSQL-Integrationsprüfungen geprüft. Die praktische Nutzung wird zusammen mit StüberlApp x DEV11, Hub DEV.10 und HocketApp DEV29 mit synthetischen Konten geprüft. Der Prüfbericht der StüberlApp beschreibt die Browser- und Neustartprüfung.

Es gibt keine neue Datenbanktabelle oder Migration. Keine bestehende BoCo-Installation wurde damit aktualisiert. Der vorhandene große Frontend-Bundlehinweis bleibt bestehen.
