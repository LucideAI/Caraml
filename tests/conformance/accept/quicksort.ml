let rec quicksort = function
  | [] -> []
  | pivot :: rest ->
    let smaller = List.filter (fun x -> x < pivot) rest in
    let larger = List.filter (fun x -> x >= pivot) rest in
    quicksort smaller @ [pivot] @ quicksort larger
let () =
  quicksort [3; 6; 1; 8; 2; 9; 2]
  |> List.map string_of_int |> String.concat " " |> print_endline
