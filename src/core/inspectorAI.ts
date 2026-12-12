type Chip={label:string;prompt:string};
const WALL:readonly Chip[]=[
  {label:'Paint colors',prompt:'Suggest 5 paint colors for this selected wall as a swatch strip anchored to it.'},
  {label:'Restyle',prompt:'Restyle this selected wall with a spatial surface of finish options anchored to it.'},
];
const FIXTURE:readonly Chip[]=[
  {label:'Replace',prompt:'Suggest replacements for this selected fixture. Offer a spatial choices panel anchored beside it.'},
  {label:'Restyle',prompt:'Restyle this selected fixture. Show material swatches or design choices anchored beside it.'},
];
const ROOM:readonly Chip[]=[
  {label:'Floor finishes',prompt:'Suggest floor finishes for this selected room as anchored material swatches.'},
  {label:'Furnish',prompt:'Furnish this selected room. Show a spatial design options panel anchored to the room.'},
];
const EMPTY:readonly Chip[]=[];
export function inspectorAIChips(kind:string):readonly Chip[]{
  return kind==='wall'?WALL:kind==='fixture'?FIXTURE:kind==='room'?ROOM:EMPTY;
}
