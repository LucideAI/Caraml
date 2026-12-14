type student = { name : string; grades : int list }
let students = [
  { name = "ann"; grades = [15; 12; 18] };
  { name = "bob"; grades = [9; 11] };
]
let average l = float_of_int (List.fold_left (+) 0 l) /. float_of_int (List.length l)
let () = List.iter (fun s -> Printf.printf "%s: %.1f\n" s.name (average s.grades)) students
let best = List.fold_left (fun acc s -> if average s.grades > average acc.grades then s else acc) (List.hd students) students
let () = print_endline best.name
let table = [("a", [1; 2]); ("b", [])]
let () = List.iter (fun (k, vs) -> print_endline (k ^ ":" ^ string_of_int (List.length vs))) table
let grid = [[1; 2; 3]; [4; 5; 6]]
let () = print_int (List.fold_left (fun acc row -> acc + List.fold_left (+) 0 row) 0 grid); print_newline ()
