// Runs the slow steps apart from the page, so that it keeps responding.
importScripts('stereo.js');
onmessage = ({ data: [name, values] }) => postMessage(Stereo[name](...values));
