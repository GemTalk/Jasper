OrderedCollection new size
UserGlobals at: #N1119 put: (UserGlobals at: #N1119 ifAbsent: [0]) + 1
1 to: 60 do: [:i | Transcript show: i printString; cr. (Delay forMilliseconds: 100) wait]
(UserGlobals at: #N1119 ifAbsent: [0]) printString
