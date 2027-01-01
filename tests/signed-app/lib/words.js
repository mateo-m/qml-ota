.pragma library
.import "names.js" as Names

var counted = 0;

function count() { return ++counted; }

function greet(name) { return `${Names.hello}, ${name} ü 100%?`; }
