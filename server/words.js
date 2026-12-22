// server/words.js — embedded word list for drawsome (MVP).
// ~330 curated, common, drawable single-word English nouns.
// Curation rules: concrete things sketched in 60 seconds; singular form;
// lowercase a-z only; no proper nouns, no abstract concepts, no multi-word
// entries; varied categories; near-duplicate concepts excluded (one entry per
// concept, e.g. no boat+ship synonyms pairs beyond distinct vessel types).

export const WORDS = [
  // Animals — mammals
  'dog', 'cat', 'horse', 'cow', 'pig', 'sheep', 'goat', 'rabbit', 'mouse',
  'squirrel', 'fox', 'wolf', 'bear', 'elephant', 'giraffe', 'zebra', 'hippo',
  'rhino', 'camel', 'llama', 'alpaca', 'kangaroo', 'koala', 'panda',
  'raccoon', 'skunk', 'hedgehog', 'sloth', 'beaver', 'otter', 'seal',
  'walrus', 'bat', 'lion', 'tiger', 'leopard', 'cheetah', 'monkey', 'gorilla',

  // Animals — birds
  'eagle', 'hawk', 'owl', 'crow', 'raven', 'parrot', 'pigeon', 'duck',
  'goose', 'swan', 'chicken', 'turkey', 'penguin', 'ostrich', 'flamingo',
  'pelican', 'stork', 'woodpecker', 'hummingbird', 'sparrow', 'robin',
  'canary', 'seagull',

  // Animals — sea life
  'fish', 'shark', 'octopus', 'squid', 'jellyfish', 'crab', 'lobster',
  'shrimp', 'oyster', 'clam', 'starfish', 'seahorse', 'tuna', 'salmon',
  'trout', 'dolphin', 'whale',

  // Animals — bugs & creepy crawlies
  'butterfly', 'bee', 'wasp', 'ant', 'fly', 'mosquito', 'dragonfly',
  'ladybug', 'beetle', 'cricket', 'grasshopper', 'spider', 'snail',
  'caterpillar',

  // Fruits & vegetables
  'apple', 'banana', 'orange', 'lemon', 'grape', 'strawberry', 'blueberry',
  'cherry', 'peach', 'plum', 'pear', 'mango', 'pineapple', 'watermelon',
  'carrot', 'potato', 'tomato', 'onion', 'garlic', 'pepper', 'cucumber',
  'lettuce', 'spinach', 'broccoli', 'cabbage', 'corn', 'mushroom',

  // Meals & snacks
  'bread', 'rice', 'pasta', 'pizza', 'burger', 'sandwich', 'taco', 'burrito',
  'hotdog', 'cake', 'cookie', 'donut', 'pie', 'pancake', 'candy',
  'chocolate', 'cheese', 'egg', 'milk', 'juice', 'coffee', 'tea', 'soup',

  // Household & kitchen
  'chair', 'table', 'bed', 'sofa', 'shelf', 'lamp', 'clock', 'mirror', 'rug',
  'pillow', 'blanket', 'bucket', 'basket', 'box', 'bottle', 'cup', 'plate',
  'bowl', 'spoon', 'fork', 'knife', 'pot', 'fridge', 'oven', 'sink', 'door',
  'window',

  // Clothing & accessories
  'shirt', 'hat', 'scarf', 'glove', 'sock', 'shoe', 'boot', 'belt', 'tie',
  'jacket', 'coat', 'dress', 'skirt', 'backpack', 'wallet',

  // Vehicles
  'car', 'bus', 'truck', 'van', 'taxi', 'bicycle', 'motorcycle', 'train',
  'subway', 'airplane', 'helicopter', 'boat', 'ship', 'canoe', 'raft',
  'submarine', 'rocket',

  // Nature & weather
  'tree', 'flower', 'grass', 'leaf', 'rock', 'mountain', 'river', 'lake',
  'ocean', 'beach', 'island', 'forest', 'desert', 'waterfall', 'volcano',
  'cave', 'sky', 'cloud', 'rain', 'snow', 'sun', 'moon', 'star', 'rainbow',
  'lightning', 'ice',

  // Buildings & places
  'house', 'apartment', 'castle', 'church', 'school', 'library', 'museum',
  'hospital', 'store', 'market', 'restaurant', 'cafe', 'hotel', 'office',
  'barn', 'tent', 'igloo', 'pyramid', 'lighthouse', 'bridge',

  // Professions
  'doctor', 'nurse', 'teacher', 'chef', 'farmer', 'firefighter', 'tailor',
  'dentist', 'lawyer', 'pilot', 'driver', 'soldier', 'artist', 'painter',
  'musician', 'singer', 'dancer', 'engineer', 'scientist', 'mechanic',

  // Tools & everyday objects
  'hammer', 'screwdriver', 'wrench', 'saw', 'drill', 'rope', 'key', 'lock',
  'pencil', 'pen', 'marker', 'crayon', 'ruler', 'bag', 'suitcase', 'umbrella',

  // Music
  'guitar', 'piano', 'violin', 'drum', 'flute', 'trumpet', 'harp',
  'accordion',

  // Sports & play
  'soccer', 'baseball', 'basketball', 'tennis', 'golf', 'hockey', 'boxing',
  'swimming', 'skiing', 'fishing', 'ball', 'kite', 'balloon', 'puzzle',

  // Body parts
  'eye', 'ear', 'nose', 'mouth', 'tooth', 'hand', 'finger', 'arm', 'leg',
  'knee', 'foot', 'head', 'hair', 'heart',

  // Tech & misc
  'camera', 'phone', 'computer', 'television', 'map', 'compass', 'telescope',
  'gift', 'money',
];