let f = function (x :: _) as l -> x + List.length l | [] -> 0
let () = print_int (f [10; 2; 3]); print_newline ()
let g ((a, b) as p) = a + b + fst p
let () = print_int (g (1, 2)); print_newline ()
let rec dedup = function
  | a :: (b :: _ as rest) -> if a = b then dedup rest else a :: dedup rest
  | l -> l
let () = print_endline (String.concat "" (List.map string_of_int (dedup [1; 1; 2; 3; 3; 3])))
